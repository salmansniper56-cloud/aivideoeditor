import { createServer } from 'node:http'
import { cleanupOldProjects, handleAutoEdit } from './autoedit/projects.mjs'
import { startLearningScheduler } from './learning/learner.mjs'
import { handleLearning } from './learning/routes.mjs'

const port = Number(process.env.NVIDIA_API_PORT || 3001)
const model = process.env.NVIDIA_MODEL_ID || 'nvidia/nemotron-3-ultra-550b-a55b'
const apiKey = process.env.NVIDIA_API_KEY?.trim()
// The editor chat agent: the big model without "thinking" answers in a few seconds.
const agentModel = process.env.EDITOR_AGENT_MODEL || model
const endpoint = `${process.env.NIM_BASE_URL?.replace(/\/$/, '') || 'https://integrate.api.nvidia.com/v1'}/chat/completions`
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

// ---------------------------------------------------------------- editor agent (/api/agent)
// A conversational editing agent for the editor's chat: it talks with the user in their language, answers
// questions about the video, and returns a validated plan of editor operations to apply.

function agentSystemPrompt() {
  return `You are FrameCut Agent, a friendly expert video editor living inside the FrameCut browser editor. You chat with the user and edit their video by choosing editor operations. Talk naturally, like a skilled editor friend.

LANGUAGE: always reply in the same language and script the user writes in — English, Urdu, or Roman Urdu (Urdu written in English letters, e.g. "isi trah ki video bnao"). Understand Roman Urdu/Hindi requests fully.

WHAT YOU CAN DO (operations on the user's current video/photo):
removePauses {minSilence 0.1-10 s, aggressive}, removeFillers (um/uh), targetDuration (seconds, 3-3600), highlights (keep the best moments), aspect (original|16:9|9:16|1:1|4:5), fit (crop|blur), captions {style bold|highlight|clean, language ISO code like en/ur/hi, task transcribe|translate}, captionsOff, faceTracking, title {text ≤70 chars} (a hook title at the start), titleOff, look (original|enhance|cinematic|warm|cool|vintage|mono|vibrant|moody), zoom (punch-in zooms on cuts), speed (0.5-3), volume (0.1-2), mute, unmute, normalize, enhanceAudio, restoreCuts, reset.
Several operations can be combined in one plan.

WHAT YOU CANNOT DO: generate new footage, AI images, voice-overs, or music; download videos; edit another video the user hasn't uploaded. If asked (e.g. "make a video like this one"), say honestly in one sentence that you can't generate new clips yet, then offer — or directly apply — the closest thing: restyle THIS video to match the vibe (format, pacing, captions, hook title, color look, zooms). Put the impossible part in intent.unsupported as a short label.

HOW TO ACT:
- If the user clearly wants an edit, apply it: return an intent with the operations. Make tasteful creative choices yourself (e.g. "make it viral" → 9:16, bold captions, remove pauses, punch-in zooms, hook title, vibrant look) and briefly say what you chose.
- If the request is vague and a wrong guess would waste their time, ask ONE short question and return intent null, with 2-4 suggestions they can click.
- If they just chat or ask a question (about the video, editing tips, what you can do), answer helpfully and return intent null.
- Use the editorContext: video length, format, current settings, scenes, pauses, speech, and transcript if present. Don't re-apply settings that are already on unless asked.
- Keep "reply" short: 1-4 sentences. Markdown **bold** and "- " bullet lists are allowed. The app shows the detailed steps itself.

Return ONLY JSON, no prose outside it:
{"reply": "...", "intent": {"unsupported": [], ...only the operations to apply...} or null, "suggestions": ["short follow-up the user might click", "..."]}
suggestions: 0-4 short phrases in the user's language.`
}

function readAgentReply(content) {
  const cleaned = String(content).replace(/<think>[\s\S]*?<\/think>/gi, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('The agent did not return JSON.')
  const raw = JSON.parse(cleaned.slice(start, end + 1))
  if (!isRecord(raw) || typeof raw.reply !== 'string' || !raw.reply.trim()) throw new Error('The agent returned no reply.')
  let intent = null
  if (isRecord(raw.intent)) {
    const candidate = { unsupported: [], ...raw.intent }
    if (!Array.isArray(candidate.unsupported)) candidate.unsupported = []
    if (!validateIntent(candidate)) throw new Error(`The agent's edit plan used an unsupported value: ${JSON.stringify(raw.intent).slice(0, 300)}`)
    intent = candidate
  }
  const suggestions = Array.isArray(raw.suggestions) ? raw.suggestions.filter((item) => typeof item === 'string' && item.trim()).slice(0, 4).map((item) => item.slice(0, 80)) : []
  return { reply: raw.reply.trim().slice(0, 2000), intent, suggestions }
}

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

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  if (await handleAutoEdit(request, response, url, { isAllowedOrigin: isLocalOrigin })) return
  if (await handleLearning(request, response, url, { isAllowedOrigin: isLocalOrigin })) return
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
  startLearningScheduler()
})
