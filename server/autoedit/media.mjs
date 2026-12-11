// ffmpeg / ffprobe helpers.
import { spawn } from 'node:child_process'
import { existsSync, copyFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg'
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe'

export function run(bin, args, { cwd, signal, onStderr } = {}) {
  return new Promise((resolve, reject) => {
    if (process.env.AUTOEDIT_DEBUG === 'all') console.error(`[run] ${bin} ${args.join(' ')}`)
    const child = spawn(bin, args, { cwd, windowsHide: true })
    let stdout = ''
    let stderr = ''
    const onAbort = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', onAbort)
    child.stdout.on('data', (data) => {
      stdout += data
    })
    child.stderr.on('data', (data) => {
      const text = data.toString()
      stderr += text
      if (stderr.length > 2_000_000) stderr = stderr.slice(-1_000_000)
      onStderr?.(text)
    })
    child.on('error', (error) => {
      signal?.removeEventListener('abort', onAbort)
      reject(error.code === 'ENOENT' ? new Error(`${bin} was not found. Install FFmpeg and make sure it is on PATH (or set FFMPEG_PATH/FFPROBE_PATH).`) : error)
    })
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) return reject(new Error('Cancelled.'))
      if (code === 0) resolve({ stdout, stderr })
      else {
        const lines = stderr.split(/[\r\n]+/).filter(Boolean)
        const important = lines.filter((line) => /error|invalid|failed|no such|cannot|unable|not found/i.test(line) && !/Terminating thread|Task finished/.test(line)).slice(0, 8)
        const tail = [...new Set([...important, ...lines.slice(-3)])].join('\n')
        if (process.env.AUTOEDIT_DEBUG) console.error(`[ffmpeg] ${args.join(' ')}\n${stderr.slice(-4000)}`)
        reject(new Error(`${path.basename(bin)} exited with code ${code}\n${tail}`))
      }
    })
  })
}

export const ffmpeg = (args, options) => run(FFMPEG, ['-hide_banner', '-nostdin', ...args], options)

export async function probe(file) {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file])
  return JSON.parse(stdout)
}

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.tif', '.tiff', '.heic'])
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus'])

function parseRate(value) {
  if (!value || value === '0/0') return 0
  const [a, b] = String(value).split('/').map(Number)
  return b ? a / b : a
}

/** Normalised description of a media file. */
export async function describeMedia(file) {
  const info = await probe(file)
  const ext = path.extname(file).toLowerCase()
  const video = info.streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1)
  const audio = info.streams.find((s) => s.codec_type === 'audio')
  let kind = 'video'
  if (IMAGE_EXT.has(ext) || (video && !audio && Number(info.format?.duration || 0) < 0.2)) kind = 'image'
  else if (!video || AUDIO_EXT.has(ext)) kind = audio ? 'audio' : 'unknown'
  let width = video?.width ?? 0
  let height = video?.height ?? 0
  const rotation = Number(video?.tags?.rotate ?? video?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0)
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width]
  return {
    kind,
    duration: kind === 'image' ? 0 : Number(info.format?.duration || video?.duration || audio?.duration || 0),
    width,
    height,
    fps: video ? Math.round(parseRate(video.avg_frame_rate || video.r_frame_rate) * 100) / 100 : 0,
    hasAudio: Boolean(audio),
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
  }
}

/** Scene-cut timestamps (seconds) using ffmpeg's scene score. */
export async function detectScenes(file, { threshold = 0.3, signal } = {}) {
  const { stderr } = await ffmpeg(['-i', file, '-an', '-sn', '-vf', `scale=256:-2,select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-'], { signal })
  const cuts = []
  for (const match of stderr.matchAll(/pts_time:([\d.]+)/g)) cuts.push(Number(match[1]))
  return cuts
}

/** Silence intervals in the audio track. */
export async function detectSilence(file, { noise = -35, minSilence = 0.4, signal } = {}) {
  const { stderr } = await ffmpeg(['-i', file, '-vn', '-af', `silencedetect=noise=${noise}dB:d=${minSilence},volumedetect`, '-f', 'null', '-'], { signal })
  const silences = []
  let start = null
  for (const line of stderr.split(/\r?\n/)) {
    const s = line.match(/silence_start: (-?[\d.]+)/)
    const e = line.match(/silence_end: ([\d.]+)/)
    if (s) start = Math.max(0, Number(s[1]))
    if (e && start !== null) {
      silences.push([start, Number(e[1])])
      start = null
    }
  }
  if (start !== null) silences.push([start, Infinity])
  const mean = stderr.match(/mean_volume: (-?[\d.]+) dB/)
  const max = stderr.match(/max_volume: (-?[\d.]+) dB/)
  return { silences, meanVolume: mean ? Number(mean[1]) : null, maxVolume: max ? Number(max[1]) : null }
}

/** Speech regions = complement of silences within [0, duration]. */
export function speechRegions(silences, duration) {
  const regions = []
  let cursor = 0
  for (const [s, e] of silences) {
    if (s - cursor > 0.25) regions.push([cursor, Math.min(s, duration)])
    cursor = Math.min(e, duration)
  }
  if (duration - cursor > 0.25) regions.push([cursor, duration])
  return regions
}

const FONT_CANDIDATES = [
  ['C:/Windows/Fonts/arialbd.ttf', 'Arial'],
  ['C:/Windows/Fonts/segoeuib.ttf', 'Segoe UI'],
  ['/System/Library/Fonts/Supplemental/Arial Bold.ttf', 'Arial'],
  ['/Library/Fonts/Arial Bold.ttf', 'Arial'],
  ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 'DejaVu Sans'],
  ['/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', 'DejaVu Sans'],
  ['/usr/share/fonts/TTF/DejaVuSans-Bold.ttf', 'DejaVu Sans'],
]

/**
 * Copy a bold font into dir as font.ttf so ffmpeg filters can reference it with a relative path
 * (avoids Windows drive-letter escaping). Returns the font family name, or null when none was found.
 */
export function ensureFont(dir) {
  const target = path.join(dir, 'fonts', 'font.ttf')
  const custom = process.env.AUTOEDIT_FONT ? [process.env.AUTOEDIT_FONT, process.env.AUTOEDIT_FONT_FAMILY || 'Arial'] : null
  const found = custom && existsSync(custom[0]) ? custom : FONT_CANDIDATES.find(([candidate]) => existsSync(candidate))
  if (!found) return null
  if (!existsSync(target)) {
    mkdirSync(path.dirname(target), { recursive: true })
    copyFileSync(found[0], target)
  }
  return found[1]
}

/** Extract frame images at specific timestamps. Returns array of { t, frame: base64jpeg }. */
export async function extractFrames(file, times, { signal, maxDimension = 256 } = {}) {
  if (!times.length) return []
  const filter = times.map((t, i) => `[0:v]ss=${t},scale=${maxDimension}:-1:flags=lanczos,format=rgb24[v${i}]`).join(';')
  const maps = times.map((_, i) => `-map [v${i}]`).join(' ')
  const { stdout } = await ffmpeg([
    '-y', '-v', 'error',
    '-i', file,
    '-filter_complex', filter,
    ...maps.split(' '),
    '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'
  ], { signal })
  const frames = []
  let offset = 0
  for (let i = 0; i < times.length; i++) {
    const len = stdout.readUInt32BE(offset)
    offset += 4
    const jpeg = stdout.subarray(offset, offset + len)
    offset += len
    frames.push({ t: times[i], frame: `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}` })
  }
  return frames
}

/** Quick media probe returning essential metadata. */
export async function probeMedia(file) {
  const info = await probe(file)
  const video = info.streams.find((s) => s.codec_type === 'video')
  const audio = info.streams.find((s) => s.codec_type === 'audio')
  return {
    duration: Number(info.format?.duration || video?.duration || audio?.duration || 0),
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    fps: video ? Math.round(parseRate(video.avg_frame_rate || video.r_frame_rate) * 100) / 100 : 0,
    hasAudio: Boolean(audio),
  }
}
