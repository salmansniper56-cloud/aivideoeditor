import { createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const API_BASE = 'https://api.pexels.com'
const MEDIA_HOSTS = new Set(['images.pexels.com', 'videos.pexels.com'])
const MAX_IMPORT_BYTES = 300 * 1024 * 1024

export const pexelsConfigured = () => Boolean(process.env.PEXELS_API_KEY?.trim())

function stockError(message, status = 502) {
  return Object.assign(new Error(message), { status })
}

async function pexelsRequest(path) {
  const apiKey = process.env.PEXELS_API_KEY?.trim()
  if (!apiKey) throw stockError('Pexels search is not configured. Set PEXELS_API_KEY on the API server.', 503)

  let response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      headers: { authorization: apiKey, accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    throw stockError('Could not reach Pexels. Check the API server connection and try again.')
  }
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 401 || response.status === 403) throw stockError('Pexels rejected the API key. Check PEXELS_API_KEY.', 502)
    if (response.status === 429) throw stockError('Pexels rate limit reached. Try again later.', 429)
    throw stockError(`Pexels returned HTTP ${response.status}. Try again later.`)
  }
  try {
    return await response.json()
  } catch {
    throw stockError('Pexels returned an invalid response.')
  }
}

function validMediaUrl(value, kind) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw stockError('Pexels returned an invalid media URL.')
  }
  const expectedHost = kind === 'photo' ? 'images.pexels.com' : 'videos.pexels.com'
  if (url.protocol !== 'https:' || url.hostname !== expectedHost || url.username || url.password) {
    throw stockError('Pexels returned an unsupported media host.')
  }
  if (kind === 'photo' && !url.pathname.startsWith('/photos/')) throw stockError('Pexels returned an unsupported photo path.')
  if (kind === 'video' && (!url.pathname.startsWith('/video-files/') || !url.pathname.toLowerCase().endsWith('.mp4'))) {
    throw stockError('Pexels returned an unsupported video path.')
  }
  return url
}

function validPageUrl(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw stockError('Pexels returned an invalid source page.')
  }
  if (url.protocol !== 'https:' || url.hostname !== 'www.pexels.com' || url.username || url.password) {
    throw stockError('Pexels returned an unsupported source page.')
  }
  return url.href
}

function getVideoFile(files) {
  if (!Array.isArray(files)) return null
  const candidates = files.filter((file) => file?.file_type === 'video/mp4' && Number.isFinite(file.width) && file.width <= 1920)
  candidates.sort((a, b) => {
    const aScore = Math.abs(a.width - 1280)
    const bScore = Math.abs(b.width - 1280)
    return aScore - bScore
  })
  return candidates.find((file) => {
    try {
      validMediaUrl(file.link, 'video')
      return true
    } catch {
      return false
    }
  }) ?? null
}

function normalizePhoto(photo) {
  if (!photo || !Number.isSafeInteger(photo.id) || typeof photo.url !== 'string' || typeof photo.src?.large !== 'string' || typeof photo.src?.medium !== 'string') {
    throw stockError('Pexels returned an invalid photo result.')
  }
  validMediaUrl(photo.src.large, 'photo')
  validMediaUrl(photo.src.medium, 'photo')
  return {
    id: String(photo.id),
    kind: 'photo',
    title: `Photo by ${String(photo.photographer || 'Pexels creator').slice(0, 100)}`,
    creator: String(photo.photographer || 'Pexels creator').slice(0, 100),
    sourceUrl: validPageUrl(photo.url),
    previewUrl: photo.src.medium,
    width: Number.isFinite(photo.width) ? photo.width : null,
    height: Number.isFinite(photo.height) ? photo.height : null,
  }
}

function normalizeVideo(video) {
  const file = getVideoFile(video?.video_files)
  if (!video || !Number.isSafeInteger(video.id) || typeof video.url !== 'string' || typeof video.image !== 'string' || !file) {
    throw stockError('Pexels returned an invalid video result.')
  }
  const preview = new URL(video.image)
  if (preview.protocol !== 'https:' || !MEDIA_HOSTS.has(preview.hostname)) throw stockError('Pexels returned an unsupported video preview.')
  return {
    id: String(video.id),
    kind: 'video',
    title: `Video by ${String(video.user?.name || 'Pexels creator').slice(0, 100)}`,
    creator: String(video.user?.name || 'Pexels creator').slice(0, 100),
    sourceUrl: validPageUrl(video.url),
    previewUrl: video.image,
    width: file.width,
    height: file.height,
    duration: Number.isFinite(video.duration) ? video.duration : null,
  }
}

export async function searchPexels(query, kind) {
  const params = new URLSearchParams({ query, per_page: '18' })
  const endpoint = kind === 'photo' ? '/v1/search' : '/v1/videos/search'
  const result = await pexelsRequest(`${endpoint}?${params}`)
  const items = kind === 'photo' ? result.photos : result.videos
  if (!Array.isArray(items)) throw stockError('Pexels returned an invalid search result.')
  return items.map(kind === 'photo' ? normalizePhoto : normalizeVideo)
}

async function getAsset(id, kind) {
  const endpoint = kind === 'photo' ? `/v1/photos/${id}` : `/v1/videos/videos/${id}`
  return pexelsRequest(endpoint)
}

export async function downloadPexelsAsset(id, kind, target, maxBytes) {
  if (!/^\d{1,20}$/.test(id)) throw stockError('Choose a valid Pexels asset.', 400)
  const asset = await getAsset(id, kind)
  let mediaUrl
  let sourceUrl
  let creator
  let name

  if (kind === 'photo') {
    mediaUrl = validMediaUrl(asset?.src?.large, kind)
    sourceUrl = validPageUrl(asset?.url)
    creator = asset?.photographer
    name = `pexels-${id}.jpg`
  } else {
    const file = getVideoFile(asset?.video_files)
    if (!file) throw stockError('Pexels has no compatible MP4 for this video.', 415)
    mediaUrl = validMediaUrl(file.link, kind)
    sourceUrl = validPageUrl(asset?.url)
    creator = asset?.user?.name
    name = `pexels-${id}.mp4`
  }
  if (typeof creator !== 'string') throw stockError('Pexels returned incomplete attribution details.')

  let response
  try {
    response = await fetch(mediaUrl, { redirect: 'error', signal: AbortSignal.timeout(120_000) })
  } catch {
    throw stockError('Could not download the selected Pexels asset.')
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw stockError(`Pexels media download returned HTTP ${response.status}.`)
  }
  const finalUrl = validMediaUrl(response.url, kind)
  if (finalUrl.hostname !== mediaUrl.hostname) throw stockError('Pexels redirected the media download to an unsupported host.')
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if ((kind === 'photo' && !['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) || (kind === 'video' && contentType !== 'video/mp4')) {
    await response.body.cancel()
    throw stockError('Pexels returned an unsupported media format.', 415)
  }

  const contentLength = Number(response.headers.get('content-length'))
  const limit = Math.min(maxBytes, MAX_IMPORT_BYTES)
  if (Number.isFinite(contentLength) && contentLength > limit) {
    await response.body.cancel()
    throw stockError(`This asset exceeds the ${Math.round(limit / 1024 / 1024)} MB import limit.`, 413)
  }

  let size = 0
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length
      if (size > limit) callback(stockError(`This asset exceeds the ${Math.round(limit / 1024 / 1024)} MB import limit.`, 413))
      else callback(null, chunk)
    },
  })
  try {
    await pipeline(Readable.fromWeb(response.body), limiter, createWriteStream(target, { flags: 'wx' }))
  } catch (error) {
    throw error.status ? error : stockError(`Pexels asset download failed: ${error.message}`)
  }

  return { name, size, sourceUrl, creator, contentType }
}
