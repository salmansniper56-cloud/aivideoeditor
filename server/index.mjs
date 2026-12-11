import { createServer } from 'node:http'
import { cleanupOldProjects, handleAutoEdit } from './autoedit/projects.mjs'
import { startLearningScheduler } from './learning/learner.mjs'
import { handleLearning } from './learning/routes.mjs'

const port = Number(process.env.NVIDIA_API_PORT || 3001)
const model = process.env.NVIDIA_MODEL_ID || 'nvidia/nemotron-3-ultra-550b-a55b'
const apiKey = process.env.NVIDIA_API_KEY?.trim()
const endpoint = 'https://integrate.api.nvidia.com/v1/chat/completions'
const allowedAspects = ['original', '16:9', '9:16', '1:1', '4:5']
const allowedFits = ['crop', 'blur']
const allowedLooks = ['original', 'enhance', 'cinematic', 'warm', 'cool', 'vintage', 'mono', 'vibrant', 'moody']
const allowedCaptionStyles = ['bold', 'highlight', 'clean']

function sendJson(response, status, value) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(value))
}

async function readJson(request) {
  const chunks = []
  let length = 0
  for await (const chunk of request) {
    length += chunk.length
    if (length > 16_384) throw Object.assign(new Error('Request is too large.'), { status: 413 })
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 })
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

function isLocalOrigin(value) {
  if (typeof value !== 'string') return false
  try {
    const origin = new URL(value)
    return ['http:', 'https:'].includes(origin.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  } catch {
    return false
  }
}

function validateIntent(value) {
  if (!isRecord(value)) return false
  const allowed = new Set([
    'removePauses', 'removeFillers', 'targetDuration', 'highlights', 'aspect', 'fit', 'captions', 'captionsOff',
    'faceTracking', 'title', 'titleOff', 'look', 'zoom', 'speed', 'volume', 'mute', 'unmute',
    'normalize', 'enhanceAudio', 'restoreCuts', 'reset', 'unsupported',
  ])
  if (Object.keys(value).some((key) => !allowed.has(key))) return false
  if (value.unsupported !== undefined && (!Array.isArray(value.unsupported) || value.unsupported.length > 8 || value.unsupported.some((item) => typeof item !== 'string' || item.length > 80))) return false
  if (value.removePauses !== undefined && (!isRecord(value.removePauses) || !isFiniteNumber(value.removePauses.minSilence, 0.1, 10) || typeof value.removePauses.aggressive !== 'boolean')) return false
  if (value.targetDuration !== undefined && !isFiniteNumber(value.targetDuration, 3, 3600)) return false
  if (value.highlights !== undefined && typeof value.highlights !== 'boolean') return false
  if (value.removeFillers !== undefined && typeof value.removeFillers !== 'boolean') return false
  if (value.aspect !== undefined && !allowedAspects.includes(value.aspect)) return false
  if (value.fit !== undefined && !allowedFits.includes(value.fit)) return false
  if (value.captions !== undefined) {
    if (!isRecord(value.captions)) return false
    if (value.captions.style !== undefined && !allowedCaptionStyles.includes(value.captions.style)) return false
    if (value.captions.task !== undefined && !['transcribe', 'translate'].includes(value.captions.task)) return false
    if (value.captions.language !== undefined && (typeof value.captions.language !== 'string' || !/^[a-z]{2,3}$/.test(value.captions.language))) return false
  }
  for (const key of ['captionsOff', 'faceTracking', 'titleOff', 'zoom', 'mute', 'unmute', 'normalize', 'enhanceAudio', 'restoreCuts', 'reset']) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') return false
  }
  if (value.title !== undefined && (!isRecord(value.title) || (value.title.text !== undefined && (typeof value.title.text !== 'string' || value.title.text.length > 70)))) return false
  if (value.look !== undefined && !allowedLooks.includes(value.look)) return false
  if (value.speed !== undefined && !isFiniteNumber(value.speed, 0.5, 3)) return false
  if (value.volume !== undefined && !isFiniteNumber(value.volume, 0.1, 2)) return false
  return true
}

function plannerMessages(prompt, context) {
  const system = `You are FrameCut's edit planner. Turn the user's request into a safe plan for existing editor operations. Do not claim to edit media yourself, download skills, execute code, or invent capabilities. Use only these operations: removePauses {minSilence, aggressive}, removeFillers (boolean), targetDuration (seconds), highlights, aspect (original|16:9|9:16|1:1|4:5), fit (crop|blur), captions {style (bold|highlight|clean), language (ISO 639-1 code), task (transcribe|translate)}, captionsOff, faceTracking (boolean), title {text}, titleOff, look (original|enhance|cinematic|warm|cool|vintage|mono|vibrant|moody), zoom (boolean), speed (0.5–3), volume (0.1–2), mute, unmute, normalize, enhanceAudio, restoreCuts, reset. Apply relevant video-editing workflow principles using these native operations: tighten pauses when requested, remove timestamped spoken filler words only when requested, and use the built-in framing, captions, titles, color looks, and pacing tools. removeFillers targets recognized um, uh, erm, er, hmm, and mm words; do not claim it removes every disfluency. Script-aligned editing or selecting the last take, storyboard generation, HyperFrames workflows, Higgsfield transformations, and saving reusable skills are not implemented; add a concise label to unsupported if requested. For audio distortion, clipping, crackling, or static, use enhanceAudio:true and normalize:true; this applies a high-pass filter and gentle compression, not full restoration. For requests outside these operations, put a short capability label in unsupported. Return ONLY JSON shaped like {"intent":{"unsupported":[]}}; include only requested fields, and always include unsupported.`
  const user = JSON.stringify({ prompt, editorContext: context })
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

function parsePlan(content) {
  const start = content.indexOf('{')
  const end = content.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('Nemotron returned an empty edit plan.')
  const plan = JSON.parse(content.slice(start, end + 1))
  if (!isRecord(plan) || !validateIntent(plan.intent)) throw new Error('Nemotron returned an invalid edit plan.')
  return { intent: plan.intent }
}

async function collectStream(response, signal) {
  if (!response.body) throw new Error('NVIDIA NIM did not return a response stream.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''

  const consume = (line) => {
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return
    const chunk = JSON.parse(data)
    const delta = chunk.choices?.[0]?.delta?.content
    if (typeof delta === 'string') content += delta
  }

  try {
    while (true) {
      if (signal.aborted) throw new Error('NVIDIA request was cancelled.')
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) consume(line)
    }
    buffer += decoder.decode()
    if (buffer) consume(buffer)
    return content
  } finally {
    reader.releaseLock()
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  if (await handleAutoEdit(request, response, url, { isAllowedOrigin: isLocalOrigin })) return
  if (await handleLearning(request, response, url, { isAllowedOrigin: isLocalOrigin })) return
  if (url.pathname === '/api/status' && request.method === 'GET') {
    sendJson(response, 200, { configured: Boolean(apiKey), model })
    return
  }
  if (url.pathname !== '/api/plan' || request.method !== 'POST') {
    sendJson(response, 404, { error: 'API route not found.' })
    return
  }
  if (!isLocalOrigin(request.headers.origin)) {
    sendJson(response, 403, { error: 'The NVIDIA planner is available only to a local FrameCut app.' })
    return
  }
  if (!apiKey) {
    sendJson(response, 503, { error: 'NVIDIA_API_KEY is not configured on the API server.' })
    return
  }

  let body
  try {
    body = await readJson(request)
  } catch (error) {
    sendJson(response, error.status ?? 400, { error: error.message })
    return
  }
  if (!isRecord(body) || typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 2000) {
    sendJson(response, 400, { error: 'Prompt must be between 1 and 2000 characters.' })
    return
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, 120_000)
  request.on('aborted', () => controller.abort())
  response.on('close', () => {
    if (!response.writableEnded) controller.abort()
  })

  try {
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model,
        messages: plannerMessages(body.prompt.trim(), body.context ?? {}),
        temperature: 1,
        top_p: 0.95,
        max_tokens: 4096,
        chat_template_kwargs: { enable_thinking: true },
        stream: true,
      }),
      signal: controller.signal,
    })
    if (!upstream.ok) {
      await upstream.body?.cancel()
      sendJson(response, 502, { error: `NVIDIA NIM returned HTTP ${upstream.status}. Check the model, account access, and server key.` })
      return
    }
    const content = await collectStream(upstream, controller.signal)
    sendJson(response, 200, parsePlan(content))
  } catch (error) {
    if (response.destroyed) return
    const status = timedOut ? 504 : 502
    sendJson(response, status, { error: timedOut ? 'NVIDIA NIM timed out. Try again or use the local planner.' : 'The NVIDIA NIM request failed. Check the API service and try again.' })
  } finally {
    clearTimeout(timer)
  }
})

// Uploaded footage and renders can be large: prune old auto-edit projects hourly.
cleanupOldProjects().catch(() => {})
setInterval(() => cleanupOldProjects().catch(() => {}), 3_600_000).unref()

server.requestTimeout = 0 // large uploads can take longer than Node's default 5 minutes

server.listen(port, '127.0.0.1', () => {
  console.log(`FrameCut AI API listening on http://127.0.0.1:${port}`)
  // Self-learning: researches editing techniques in the background (see server/learning/learner.mjs).
  startLearningScheduler()
})
