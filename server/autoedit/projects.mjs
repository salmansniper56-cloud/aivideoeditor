// Project store + pipeline orchestration + HTTP routes for AI auto-edit.
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import { analyzeClip } from './analyze.mjs'
import { direct, validateEdl } from './director.mjs'
import { renderEdl } from './render.mjs'
import { ensureFont } from './media.mjs'
import { mapLimit, models, nimConfigured } from './nim.mjs'
import { downloadPexelsAsset, pexelsConfigured, searchPexels } from './stock.mjs'

const DATA_DIR = path.resolve(process.env.AUTOEDIT_DATA_DIR || path.join(process.cwd(), '.autoedit-data'))
const MAX_FILE_BYTES = Number(process.env.AUTOEDIT_MAX_FILE_MB || 4096) * 1024 * 1024
const MAX_FILES = 40
const ALLOWED_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.mts', '.m2ts', '.3gp', '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.heic', '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus'])
const MIME = { '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.srt': 'application/x-subrip', '.json': 'application/json' }

const projects = new Map() // id -> state (in memory, persisted to project.json)

const isId = (value) => typeof value === 'string' && /^[a-z0-9]{6,32}$/.test(value)
const now = () => new Date().toISOString()

function projectDir(id) {
  return path.join(DATA_DIR, id)
}

async function save(project) {
  const { controller, ...rest } = project
  await writeFile(path.join(projectDir(project.id), 'project.json'), JSON.stringify(rest, null, 1))
}

async function load(id) {
  if (!isId(id)) return null
  if (projects.has(id)) return projects.get(id)
  const file = path.join(projectDir(id), 'project.json')
  if (!existsSync(file)) return null
  const project = JSON.parse(await readFile(file, 'utf8'))
  if (project.job?.status === 'running') {
    project.job.status = 'failed'
    project.job.error = 'The server restarted while this job was running.'
  }
  projects.set(id, project)
  return project
}

function publicView(project) {
  const { controller, ...rest } = project
  return {
    ...rest,
    clips: project.clips.map(({ file, ...clip }) => clip),
  }
}

// ---------------------------------------------------------------- pipeline

const STEP_DEFS = [
  { id: 'analyze', label: 'Watch & listen to footage', model: () => `${models.vision.split('/').pop()} + ${models.audio.split('/').pop()}` },
  { id: 'direct', label: 'Plan the edit', model: () => models.director.split('/').pop() },
  { id: 'render', label: 'Render the video', model: () => 'FFmpeg' },
]

async function runJob(project, { prompt, options, revise, edlOverride }) {
  const controller = new AbortController()
  project.controller = controller
  const signal = controller.signal
  const runId = `r${Date.now().toString(36)}`
  const job = {
    id: runId,
    status: 'running',
    prompt,
    options,
    revise: Boolean(revise),
    startedAt: now(),
    progress: 0,
    steps: STEP_DEFS.map((step) => ({ id: step.id, label: step.label, model: step.model(), status: 'pending', detail: '' })),
    log: [],
  }
  project.job = job
  const log = (message) => {
    job.log.push({ at: now(), message })
    if (job.log.length > 200) job.log.shift()
  }
  const step = (id, patch) => Object.assign(job.steps.find((s) => s.id === id), patch)
  const dir = projectDir(project.id)

  try {
    // 1. Analysis (cached per clip)
    step('analyze', { status: 'running', startedAt: now() })
    const font = ensureFont(dir)
    let analyzed = 0
    const analyses = await mapLimit(project.clips, 2, async (clip) => {
      const analysis = await analyzeClip(clip, { projectDir: dir, font, signal, log })
      analyzed++
      step('analyze', { detail: `${analyzed}/${project.clips.length} files` })
      job.progress = 0.35 * (analyzed / project.clips.length)
      Object.assign(clip, { kind: analysis.kind, duration: analysis.duration, width: analysis.width, height: analysis.height, thumbnail: analysis.thumbnail, summary: analysis.summary, audioType: analysis.audioType ?? null, bpm: analysis.beats?.bpm ?? null, hasSpeech: Boolean(analysis.transcript?.length), frames: (analysis.samples ?? []).map((s) => ({ t: s.t, frame: s.frame, description: s.description ?? '' })) })
      return { ...analysis, file: clip.file }
    })
    step('analyze', { status: 'done' })
    if (!analyses.some((a) => a.kind === 'video' || a.kind === 'image')) throw new Error('Upload at least one video or photo.')
    const clipsById = new Map(analyses.map((a) => [a.id, a]))

    // 2. Direction
    step('direct', { status: 'running', startedAt: now() })
    let plan
    if (edlOverride) {
      plan = { ...validateEdl(edlOverride, analyses, {}), model: 'manual' }
      log('Using the edited plan.')
    } else {
      plan = await direct({ prompt, options, clips: analyses, previous: revise ? project.result?.edl : null, signal, log })
    }
    job.progress = 0.5
    job.edl = plan.edl
    job.warnings = plan.warnings
    step('direct', { status: 'done', detail: `${plan.edl.segments.length} shots · ${plan.edl.duration}s · ${plan.model.split('/').pop()}` })
    await save(project)

    // 3. Render
    step('render', { status: 'running', startedAt: now() })
    const runDir = path.join(dir, 'renders', runId)
    const output = await renderEdl({
      edl: plan.edl,
      clipsById,
      runDir,
      signal,
      log,
      onProgress: (p) => {
        job.progress = 0.5 + 0.5 * p
        step('render', { detail: `${Math.round(p * 100)}%` })
      },
    })
    step('render', { status: 'done', detail: `${output.width}x${output.height} · ${output.duration.toFixed(1)}s` })
    await writeFile(path.join(runDir, 'edl.json'), JSON.stringify(plan.edl, null, 2))
    const base = `/api/autoedit/projects/${project.id}/files/renders/${runId}`
    project.result = {
      runId,
      prompt,
      edl: plan.edl,
      model: plan.model,
      warnings: plan.warnings,
      video: `${base}/${output.file}`,
      poster: `${base}/${output.poster}`,
      srt: output.srt ? `${base}/${output.srt}` : null,
      edlUrl: `${base}/edl.json`,
      duration: output.duration,
      width: output.width,
      height: output.height,
      createdAt: now(),
    }
    project.history = [...(project.history ?? []), { runId, prompt, createdAt: now(), video: project.result.video, poster: project.result.poster, title: plan.edl.title }].slice(-20)
    job.status = 'done'
    job.progress = 1
    log('Done.')
  } catch (error) {
    job.status = signal.aborted ? 'cancelled' : 'failed'
    job.error = signal.aborted ? 'Cancelled.' : error.message
    for (const s of job.steps) if (s.status === 'running') s.status = 'failed'
    log(`Error: ${job.error.split('\n')[0]}`)
    console.error('[autoedit]', error)
  } finally {
    job.finishedAt = now()
    project.controller = null
    await save(project).catch(() => {})
  }
}

// ---------------------------------------------------------------- HTTP

function sendJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(value))
}

async function readJson(request, limit = 262_144) {
  const chunks = []
  let length = 0
  for await (const chunk of request) {
    length += chunk.length
    if (length > limit) throw Object.assign(new Error('Request is too large.'), { status: 413 })
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 })
  }
}

function safeName(name) {
  const base = path.basename(String(name || 'clip')).replace(/[^\w.\- ]+/g, '_').slice(-120)
  return base || 'clip'
}

async function serveFile(request, response, file) {
  let info
  try {
    info = await stat(file)
    if (!info.isFile()) throw new Error()
  } catch {
    return sendJson(response, 404, { error: 'File not found.' })
  }
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
  const range = request.headers.range?.match(/bytes=(\d*)-(\d*)/)
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-cache' }
  if (new URL(request.url, 'http://x').searchParams.has('download')) headers['content-disposition'] = `attachment; filename="${path.basename(file)}"`
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1
    if (start >= info.size || start > end) {
      response.writeHead(416, { 'content-range': `bytes */${info.size}` })
      return response.end()
    }
    response.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${info.size}`, 'content-length': end - start + 1 })
    return pipeline(createReadStream(file, { start, end }), response).catch(() => {})
  }
  response.writeHead(200, { ...headers, 'content-length': info.size })
  return pipeline(createReadStream(file), response).catch(() => {})
}

/**
 * Handle /api/autoedit/* routes. Returns true when the request was handled.
 * isAllowedOrigin(origin) guards every state-changing request.
 */
export async function handleAutoEdit(request, response, url, { isAllowedOrigin }) {
  if (!url.pathname.startsWith('/api/autoedit')) return false
  const parts = url.pathname.split('/').filter(Boolean).slice(2) // after api/autoedit
  const method = request.method
  const mutating = method !== 'GET' && method !== 'HEAD'
  if (mutating && !isAllowedOrigin(request.headers.origin)) {
    sendJson(response, 403, { error: 'Auto-edit is only available to the local FrameCut app.' })
    return true
  }

  try {
    // GET /api/autoedit/status
    if (parts[0] === 'status' && method === 'GET') {
      sendJson(response, 200, { configured: nimConfigured(), stockConfigured: pexelsConfigured(), models })
      return true
    }
    if (parts[0] === 'stock' && parts[1] === 'search' && method === 'GET') {
      if (!isAllowedOrigin(request.headers.origin)) return sendJson(response, 403, { error: 'Stock search is only available to the local FrameCut app.' }), true
      const query = url.searchParams.get('query')?.trim() ?? ''
      const kind = url.searchParams.get('kind')
      if (!query || query.length > 120 || !['photo', 'video'].includes(kind)) {
        return sendJson(response, 400, { error: 'Search needs a query of 1–120 characters and a supported media type.' }), true
      }
      sendJson(response, 200, { results: await searchPexels(query, kind) })
      return true
    }
    if (parts[0] !== 'projects') {
      sendJson(response, 404, { error: 'Route not found.' })
      return true
    }

    // POST /api/autoedit/projects
    if (parts.length === 1 && method === 'POST') {
      const id = randomBytes(8).toString('hex')
      await mkdir(path.join(projectDir(id), 'uploads'), { recursive: true })
      const project = { id, createdAt: now(), clips: [], job: null, result: null, history: [] }
      projects.set(id, project)
      await save(project)
      sendJson(response, 201, publicView(project))
      return true
    }

    const project = await load(parts[1])
    if (!project) {
      sendJson(response, 404, { error: 'Project not found.' })
      return true
    }
    const dir = projectDir(project.id)

    // GET /api/autoedit/projects/:id
    if (parts.length === 2 && method === 'GET') {
      sendJson(response, 200, publicView(project))
      return true
    }

    // POST /api/autoedit/projects/:id/stock-import { id, kind }
    if (parts[2] === 'stock-import' && parts.length === 3 && method === 'POST') {
      if (!pexelsConfigured()) return sendJson(response, 503, { error: 'Pexels search is not configured. Set PEXELS_API_KEY on the API server.' }), true
      if (project.job?.status === 'running') return sendJson(response, 409, { error: 'Wait for the current job to finish.' }), true
      if (project.clips.length >= MAX_FILES) return sendJson(response, 400, { error: `At most ${MAX_FILES} files per project.` }), true
      const body = await readJson(request, 1024)
      const assetId = typeof body.id === 'string' ? body.id : ''
      const kind = body.kind
      if (!/^\d{1,20}$/.test(assetId) || !['photo', 'video'].includes(kind)) {
        return sendJson(response, 400, { error: 'Choose a valid Pexels photo or video.' }), true
      }

      project.nextClip = (project.nextClip ?? project.clips.length) + 1
      const clipId = `c${project.nextClip}`
      const extension = kind === 'photo' ? '.jpg' : '.mp4'
      const target = path.join(dir, 'uploads', `${clipId}${extension}`)
      const temp = `${target}.part`
      try {
        const downloaded = await downloadPexelsAsset(assetId, kind, temp, MAX_FILE_BYTES)
        await rename(temp, target)
        const clip = {
          id: clipId,
          name: safeName(downloaded.name),
          file: target,
          size: downloaded.size,
          uploadedAt: now(),
          source: 'Pexels',
          sourceUrl: downloaded.sourceUrl,
          creator: downloaded.creator,
        }
        project.clips.push(clip)
        await save(project)
        sendJson(response, 201, publicView(project))
      } catch (error) {
        await rm(temp, { force: true })
        throw error
      }
      return true
    }

    // PUT /api/autoedit/projects/:id/clips?name=file.mp4  (raw body upload)
    if (parts[2] === 'clips' && parts.length === 3 && method === 'PUT') {
      if (project.job?.status === 'running') return sendJson(response, 409, { error: 'Wait for the current job to finish.' }), true
      if (project.clips.length >= MAX_FILES) return sendJson(response, 400, { error: `At most ${MAX_FILES} files per project.` }), true
      const name = safeName(url.searchParams.get('name'))
      const ext = path.extname(name).toLowerCase()
      if (!ALLOWED_EXT.has(ext)) return sendJson(response, 415, { error: `${name}: unsupported file type.` }), true
      const declared = Number(request.headers['content-length'] || 0)
      if (declared > MAX_FILE_BYTES) return sendJson(response, 413, { error: `${name} is larger than the ${MAX_FILE_BYTES / 1024 / 1024} MB limit.` }), true
      // Short, stable ids ("c1", "c2", ...) are easy for the director model to reference.
      project.nextClip = (project.nextClip ?? project.clips.length) + 1
      const id = `c${project.nextClip}`
      const target = path.join(dir, 'uploads', `${id}${ext}`)
      const temp = `${target}.part`
      let received = 0
      request.on('data', (chunk) => {
        received += chunk.length
        if (received > MAX_FILE_BYTES) request.destroy(new Error('File too large.'))
      })
      try {
        await pipeline(request, createWriteStream(temp))
      } catch (error) {
        await rm(temp, { force: true })
        if (!response.headersSent) sendJson(response, 400, { error: `Upload of ${name} failed: ${error.message}` })
        return true
      }
      await rename(temp, target)
      const clip = { id, name, file: target, size: received, uploadedAt: now() }
      project.clips.push(clip)
      await save(project)
      sendJson(response, 201, { id: clip.id, name, size: received })
      return true
    }

    // DELETE /api/autoedit/projects/:id/clips/:clipId
    if (parts[2] === 'clips' && parts.length === 4 && method === 'DELETE') {
      if (project.job?.status === 'running') return sendJson(response, 409, { error: 'Wait for the current job to finish.' }), true
      const index = project.clips.findIndex((clip) => clip.id === parts[3])
      if (index < 0) return sendJson(response, 404, { error: 'Clip not found.' }), true
      const [removed] = project.clips.splice(index, 1)
      await rm(removed.file, { force: true })
      await rm(path.join(dir, 'analysis', `${removed.id}.json`), { force: true })
      await save(project)
      sendJson(response, 200, publicView(project))
      return true
    }

    // POST /api/autoedit/projects/:id/run  { prompt, options, revise, edl }
    if (parts[2] === 'run' && method === 'POST') {
      if (!nimConfigured()) return sendJson(response, 503, { error: 'NVIDIA_API_KEY is not configured on the API server.' }), true
      if (project.job?.status === 'running') return sendJson(response, 409, { error: 'A job is already running for this project.' }), true
      const body = await readJson(request)
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 4000) : ''
      if (!prompt && !body.edl) return sendJson(response, 400, { error: 'Describe the edit you want.' }), true
      if (!project.clips.length) return sendJson(response, 400, { error: 'Upload at least one clip first.' }), true
      if (body.revise && !project.result) return sendJson(response, 400, { error: 'There is no previous edit to revise.' }), true
      const options = {
        aspect: ['auto', '16:9', '9:16', '1:1', '4:5'].includes(body.options?.aspect) ? body.options.aspect : 'auto',
        targetDuration: Number.isFinite(body.options?.targetDuration) && body.options.targetDuration >= 3 && body.options.targetDuration <= 3600 ? body.options.targetDuration : null,
        captions: ['auto', 'on', 'off'].includes(body.options?.captions) ? body.options.captions : 'auto',
      }
      runJob(project, { prompt, options, revise: Boolean(body.revise), edlOverride: body.edl && typeof body.edl === 'object' ? body.edl : null })
      sendJson(response, 202, publicView(project))
      return true
    }

    // POST /api/autoedit/projects/:id/cancel
    if (parts[2] === 'cancel' && method === 'POST') {
      project.controller?.abort()
      sendJson(response, 200, { ok: true })
      return true
    }

    // GET /api/autoedit/projects/:id/files/<relative path>
    if (parts[2] === 'files' && method === 'GET') {
      const relative = parts.slice(3).map(decodeURIComponent).join('/')
      const file = path.resolve(dir, relative)
      const allowed = ['renders', 'frames'].some((folder) => file.startsWith(path.join(dir, folder) + path.sep))
      if (!allowed || relative.includes('..')) return sendJson(response, 403, { error: 'Not allowed.' }), true
      await serveFile(request, response, file)
      return true
    }

    sendJson(response, 404, { error: 'Route not found.' })
    return true
  } catch (error) {
    console.error('[autoedit]', error)
    if (!response.headersSent) sendJson(response, error.status ?? 500, { error: error.message })
    return true
  }
}

/** Remove projects older than AUTOEDIT_RETENTION_HOURS (default 72). */
export async function cleanupOldProjects() {
  const hours = Number(process.env.AUTOEDIT_RETENTION_HOURS || 72)
  if (!existsSync(DATA_DIR)) return
  for (const id of await readdir(DATA_DIR)) {
    const info = await stat(path.join(DATA_DIR, id)).catch(() => null)
    if (info && Date.now() - info.mtimeMs > hours * 3_600_000 && projects.get(id)?.job?.status !== 'running') {
      projects.delete(id)
      await rm(path.join(DATA_DIR, id), { recursive: true, force: true })
    }
  }
}
