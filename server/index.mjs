import path from 'node:path'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { cleanupOldProjects, handleAutoEdit } from './autoedit/projects.mjs'
import { agentSystemPrompt, readAgentReply, validateIntent } from './editor-agent-core.mjs'
import { handleLearning } from './learning/routes.mjs'
import { agentAvailable, builtinSkillList, handleChat, localInfo, resolveApproval, serveWorkspaceFile, setDesktopAuto } from './chat.mjs'

const port = Number(process.env.NVIDIA_API_PORT || 3001)
const model = process.env.NVIDIA_MODEL_ID || 'nvidia/nemotron-3-ultra-550b-a55b'
const apiKey = process.env.NVIDIA_API_KEY?.trim()
// The editor chat agent: the big model without "thinking" answers in a few seconds.
const agentModel = process.env.EDITOR_AGENT_MODEL || model
const endpoint = `${process.env.NIM_BASE_URL?.replace(/\/$/, '') || 'https://integrate.api.nvidia.com/v1'}/chat/completions`
function sendJson(response, status, value) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(value))
}

async function readJson(request, limit = 16_384) {
  const chunks = []
  let length = 0
  for await (const chunk of request) {
    length += chunk.length
    if (length > limit) throw Object.assign(new Error('Request is too large.'), { status: 413 })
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

async function handlePlatformPlan(request, response) {
  if (request.method !== 'POST') return false
  if (!isLocalOrigin(request.headers.origin)) {
    sendJson(response, 403, { error: 'Agent planning is only available through an authenticated Agent Platform deployment.' })
    return true
  }
  if (!apiKey) {
    sendJson(response, 503, { error: 'NVIDIA_API_KEY is not configured.' })
    return true
  }
  let body
  try { body = await readJson(request, 16_384) } catch (error) { sendJson(response, error.status ?? 400, { error: error.message }); return true }
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt || prompt.length > 4000) { sendJson(response, 400, { error: 'Task must be between 1 and 4000 characters.' }); return true }
  const system = `You are FrameCut Agent, a Nemotron-powered autonomous work planner. Convert the user goal into a concise, practical execution plan for an isolated cloud workspace. You can use controlled tools: repository files, shell commands, package installation, web research, browser testing, git, document generation, FFmpeg video editing, and artifact export. Never claim a tool has already run. Return ONLY JSON: {"summary":"one sentence","steps":[{"title":"max 8 words","detail":"one concise sentence","tool":"one of files|shell|web|browser|git|documents|video|artifact"}],"needsApproval":["only external, destructive, paid, upload, publish, or credential actions"]}. Include 3 to 7 steps.`
  try {
    const upstream = await fetch(endpoint, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: agentModel, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }], temperature: 0.3, max_tokens: 1400, chat_template_kwargs: { enable_thinking: false } }) })
    if (!upstream.ok) throw new Error(`NVIDIA NIM returned HTTP ${upstream.status}.`)
    const content = String((await upstream.json()).choices?.[0]?.message?.content ?? '')
    const start = content.indexOf('{'); const end = content.lastIndexOf('}')
    const plan = JSON.parse(content.slice(start, end + 1))
    if (!isRecord(plan) || typeof plan.summary !== 'string' || !Array.isArray(plan.steps) || !Array.isArray(plan.needsApproval)) throw new Error('Nemotron returned an invalid task plan.')
    sendJson(response, 200, { plan })
  } catch (error) {
    sendJson(response, 502, { error: `Agent planning failed: ${error.message}` })
  }
  return true
}

async function handlePlatformTask(request, response) {
  if (request.method !== 'POST') return false
  if (!isLocalOrigin(request.headers.origin)) {
    sendJson(response, 403, { error: 'A deployed Agent Platform must authenticate the user before starting a workspace.' })
    return true
  }
  const runner = process.env.AGENT_RUNNER_URL?.replace(/\/$/, '')
  const runnerToken = process.env.AGENT_RUNNER_TOKEN?.trim()
  if (!runner || !runnerToken) {
    sendJson(response, 503, { error: 'The cloud execution runner is not configured. Set AGENT_RUNNER_URL and AGENT_RUNNER_TOKEN on the API server.' })
    return true
  }
  let body
  try { body = await readJson(request, 32_768) } catch (error) { sendJson(response, error.status ?? 400, { error: error.message }); return true }
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt || prompt.length > 16_000) { sendJson(response, 400, { error: 'Task must be between 1 and 16000 characters.' }); return true }
  const id = `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  try {
    const upstream = await fetch(`${runner}/tasks`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-agent-runner-token': runnerToken }, body: JSON.stringify({ id, prompt }) })
    const result = await upstream.json().catch(() => ({}))
    if (!upstream.ok) throw new Error(result.error || `Runner returned HTTP ${upstream.status}.`)
    sendJson(response, 200, result)
  } catch (error) {
    sendJson(response, 502, { error: `Cloud workspace failed: ${error.message}` })
  }
  return true
}

async function handlePlatformArtifact(request, response, url) {
  const match = url.pathname.match(/^\/api\/platform\/tasks\/([^/]+)\/files\/(.+)$/)
  if (!match || request.method !== 'GET') return false
  if (!isLocalOrigin(request.headers.origin)) { sendJson(response, 403, { error: 'A deployed Agent Platform must authenticate artifact downloads.' }); return true }
  const runner = process.env.AGENT_RUNNER_URL?.replace(/\/$/, '')
  const runnerToken = process.env.AGENT_RUNNER_TOKEN?.trim()
  if (!runner || !runnerToken) { sendJson(response, 503, { error: 'The cloud execution runner is not configured.' }); return true }
  try {
    const filePath = decodeURIComponent(match[2])
    const upstream = await fetch(`${runner}/tasks/${encodeURIComponent(decodeURIComponent(match[1]))}/files/${filePath.split('/').map(encodeURIComponent).join('/')}`, { headers: { 'x-agent-runner-token': runnerToken } })
    if (!upstream.ok) { const detail = await upstream.json().catch(() => ({})); throw new Error(detail.error || `Runner returned HTTP ${upstream.status}.`) }
    const bytes = Buffer.from(await upstream.arrayBuffer())
    response.writeHead(200, { 'content-type': upstream.headers.get('content-type') || 'application/octet-stream', 'content-disposition': upstream.headers.get('content-disposition') || 'attachment', 'cache-control': 'no-store' })
    response.end(bytes)
  } catch (error) { sendJson(response, 502, { error: `Artifact download failed: ${error.message}` }) }
  return true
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

// ---------------------------------------------------------------- editor agent (/api/agent)
// A conversational editing agent for the editor's chat: it talks with the user in their language, answers
// questions about the video, and returns a validated plan of editor operations to apply.

async function handleEditorAgent(request, response) {
  if (!isLocalOrigin(request.headers.origin)) return sendJson(response, 403, { error: 'The FrameCut agent is available only to a local FrameCut app.' })
  if (!apiKey) return sendJson(response, 503, { error: 'NVIDIA_API_KEY is not configured on the API server.' })
  let body
  try {
    body = await readJson(request, 65_536)
  } catch (error) {
    return sendJson(response, error.status ?? 400, { error: error.message })
  }
  if (!isRecord(body) || typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 4000) {
    return sendJson(response, 400, { error: 'Message must be between 1 and 4000 characters.' })
  }
  const history = (Array.isArray(body.history) ? body.history : [])
    .filter((m) => isRecord(m) && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim())
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.text.slice(0, 2000) }))
  const messages = [{ role: 'system', content: agentSystemPrompt() }]
  for (const m of history) {
    const last = messages[messages.length - 1]
    if (last.role === m.role) last.content += `\n\n${m.content}`
    else messages.push(m)
  }
  const userContent = JSON.stringify({ message: body.prompt.trim(), editorContext: isRecord(body.context) ? body.context : {} }).slice(0, 24_000)
  if (messages[messages.length - 1].role === 'user') messages.push({ role: 'assistant', content: '(continuing)' })
  messages.push({ role: 'user', content: userContent })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 90_000)
  response.on('close', () => {
    if (!response.writableEnded) controller.abort()
  })
  const ask = async (msgs) => {
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ model: agentModel, messages: msgs, temperature: 0.5, top_p: 0.95, max_tokens: 2500, chat_template_kwargs: { enable_thinking: false }, stream: false }),
      signal: controller.signal,
    })
    if (!upstream.ok) throw Object.assign(new Error(`NVIDIA NIM returned HTTP ${upstream.status}.`), { upstream: true })
    const json = await upstream.json()
    return String(json.choices?.[0]?.message?.content ?? '')
  }
  try {
    let content = await ask(messages)
    let result
    try {
      result = readAgentReply(content)
    } catch (error) {
      // One retry with the problem explained, then give up on the edit but keep any reply.
      content = await ask([...messages, { role: 'assistant', content }, { role: 'user', content: `That answer could not be used: ${error.message} Return ONLY the corrected JSON in the required shape.` }])
      result = readAgentReply(content)
    }
    sendJson(response, 200, { ...result, model: agentModel })
  } catch (error) {
    if (response.destroyed) return
    sendJson(response, controller.signal.aborted ? 504 : 502, { error: controller.signal.aborted ? 'The FrameCut agent took too long. Try again.' : error.upstream ? `${error.message} Check the model and API key.` : `The FrameCut agent failed: ${error.message}` })
  } finally {
    clearTimeout(timer)
  }
}

// Desktop app: serve the built web UI (dist/) from this same server when SERVE_STATIC is set.
const STATIC_DIR = process.env.SERVE_STATIC ? path.resolve(process.env.SERVE_STATIC) : ''
const STATIC_MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
async function serveStatic(url, response) {
  let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'
  let file = path.resolve(STATIC_DIR, rel)
  if (!file.startsWith(STATIC_DIR)) { response.writeHead(403); response.end(); return }
  let info = await stat(file).catch(() => null)
  if (!info?.isFile()) { file = path.join(STATIC_DIR, 'index.html'); info = await stat(file).catch(() => null) } // SPA fallback
  if (!info) { response.writeHead(404); response.end('Not found'); return }
  response.writeHead(200, { 'content-type': STATIC_MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': file.endsWith('index.html') ? 'no-store' : 'public, max-age=31536000, immutable' })
  createReadStream(file).pipe(response)
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  if (STATIC_DIR && !url.pathname.startsWith('/api/') && request.method === 'GET') { await serveStatic(url, response); return }
  if (await handleAutoEdit(request, response, url, { isAllowedOrigin: isLocalOrigin })) return
  if (await handleLearning(request, response, url, { isAllowedOrigin: isLocalOrigin })) return
  if (url.pathname === '/api/platform/plan' && await handlePlatformPlan(request, response)) return
  if (url.pathname === '/api/platform/tasks' && await handlePlatformTask(request, response)) return
  if (await handlePlatformArtifact(request, response, url)) return
  if (url.pathname === '/api/chat-config' && request.method === 'GET') { sendJson(response, 200, { agent: agentAvailable(), local: localInfo(), skills: builtinSkillList() }); return }
  if (url.pathname === '/api/chat-approve' && request.method === 'POST') {
    if (!isLocalOrigin(request.headers.origin)) { sendJson(response, 403, { error: 'Forbidden' }); return }
    let b; try { b = await readJson(request, 4096) } catch (e) { sendJson(response, 400, { error: e.message }); return }
    sendJson(response, 200, { ok: resolveApproval(b?.id, b?.allow, b?.always) }); return
  }
  if (url.pathname === '/api/chat-mode' && request.method === 'POST') {
    if (!isLocalOrigin(request.headers.origin)) { sendJson(response, 403, { error: 'Forbidden' }); return }
    let b; try { b = await readJson(request, 1024) } catch (e) { sendJson(response, 400, { error: e.message }); return }
    sendJson(response, 200, { autonomous: setDesktopAuto(b?.autonomous) }); return
  }
  if (url.pathname === '/api/chat-file' && request.method === 'GET') { await serveWorkspaceFile(url, response); return }
  if (url.pathname === '/api/chat' && request.method === 'POST') {
    if (!isLocalOrigin(request.headers.origin)) { sendJson(response, 403, { error: 'Chat is only available from the local app.' }); return }
    await handleChat(request, response, { apiKey, readJson })
    return
  }
  if (url.pathname === '/api/status' && request.method === 'GET') {
    sendJson(response, 200, { configured: Boolean(apiKey), model, agent: Boolean(apiKey) })
    return
  }
  if (url.pathname === '/api/agent' && request.method === 'POST') {
    await handleEditorAgent(request, response)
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
  // Started automatically by learner.mjs on import.
})
