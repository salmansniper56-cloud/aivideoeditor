// SalmanAI chat: streaming, Claude-style assistant on NVIDIA Nemotron with web tools.
import { readPage, webSearch } from './learning/web.mjs'
import { BUILTIN_SKILLS } from './skills-index.mjs'
import { convertFor, detectFileIntent, suggestName } from './file-intent.mjs'
import { fileExists, localExec, localMode, localRoot, openLocalFile, shellName } from './local-agent.mjs'

const OFFICE_SKILLS = new Set(['docx', 'pdf', 'pptx', 'xlsx'])

export const builtinSkillList = () => BUILTIN_SKILLS.map((k) => ({ name: k.name, description: k.description }))

const BASE = process.env.NIM_BASE_URL?.replace(/\/$/, '') || 'https://integrate.api.nvidia.com/v1'
const MODELS = {
  ultra: process.env.NVIDIA_MODEL_ID || 'nvidia/nemotron-3-ultra-550b-a55b',
  fast: process.env.NIM_DIRECTOR_FALLBACK_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
  vision: process.env.NIM_VISION_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
}
const MAX_STEPS = Number(process.env.CHAT_MAX_STEPS || 60)
const runnerUrl = () => process.env.AGENT_RUNNER_URL?.replace(/\/$/, '')
const runnerToken = () => process.env.AGENT_RUNNER_TOKEN?.trim()
export const agentAvailable = () => localMode() || Boolean(runnerUrl() && runnerToken())
export const localInfo = () => (localMode() ? { folder: localRoot(), shell: shellName(), platform: process.platform, autonomous: desktopAuto } : null)

// Desktop approvals: the agent waits for the user's Allow/Deny before running a command or overwriting a file.
const pendingApprovals = new Map()
// Desktop autonomous mode: when on, the agent runs commands without asking (the user turns it on in the app).
let desktopAuto = false
export const desktopAutoMode = () => desktopAuto
export function setDesktopAuto(on) {
  desktopAuto = Boolean(on)
  if (desktopAuto) for (const [id, done] of [...pendingApprovals]) { pendingApprovals.delete(id); done(true) } // approve anything waiting
  return desktopAuto
}
export function resolveApproval(id, allow, always = false) {
  if (always && allow) setDesktopAuto(true)
  const p = pendingApprovals.get(String(id))
  if (!p) return false
  pendingApprovals.delete(String(id)); p(Boolean(allow)); return true
}
function waitForApproval(id, signal) {
  return new Promise((resolve) => {
    const done = (v) => { clearTimeout(t); pendingApprovals.delete(id); resolve(v) }
    const t = setTimeout(() => done(false), 30 * 60_000)
    pendingApprovals.set(id, done)
    signal.addEventListener('abort', () => done(false), { once: true })
  })
}

const AGENT_TOOLS = [
  { type: 'function', function: { name: 'bash', description: 'Run a shell command in your persistent Linux workspace (Node 22, Python 3, git, ffmpeg, curl available; you can npm/pip install). Returns exit code and output.', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
  { type: 'function', function: { name: 'write_file', description: 'Create or overwrite a file in the workspace.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'read_file', description: 'Read a text file from the workspace.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'list_files', description: 'List all files in the workspace.', parameters: { type: 'object', properties: {} } } },
]

async function runnerExec(workspace, tool, args, signal) {
  if (localMode()) return localExec(tool, args, signal)
  const res = await fetch(`${runnerUrl()}/workspaces/${encodeURIComponent(workspace)}/exec`, { method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-agent-runner-token': runnerToken() }, body: JSON.stringify({ tool, args }) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `Runner returned HTTP ${res.status}`)
  return json
}

const FILE_MIME = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', pdf: 'application/pdf', html: 'text/plain; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', json: 'application/json', csv: 'text/csv' }

/** Streams a workspace file to the browser. ?inline=1 serves media/PDF inline (for players), else as a download. */
export async function serveWorkspaceFile(url, response) {
  const ws = url.searchParams.get('ws') ?? ''
  const filePath = url.searchParams.get('path') ?? ''
  if (localMode() && ws === 'local' && filePath) {
    try {
      const { stream, size } = await openLocalFile(filePath)
      const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
      const name = filePath.split(/[\\/]/).pop().replace(/[^\w.-]+/g, '_')
      const inline = url.searchParams.get('inline') === '1' && FILE_MIME[ext]
      response.writeHead(200, { 'content-type': inline ? FILE_MIME[ext] : 'application/octet-stream', 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"`, 'content-length': String(size), 'cache-control': 'no-store' })
      stream.pipe(response)
    } catch (error) { response.writeHead(404, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: `File not available: ${error.message}` })) }
    return
  }
  if (!/^chat-[a-z0-9-]{3,48}$/.test(ws) || !filePath) { response.writeHead(400, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: 'Invalid file request.' })); return }
  try {
    const upstream = await downloadWorkspaceFile(ws, filePath)
    if (!upstream.ok || !upstream.body) throw new Error(`HTTP ${upstream.status}`)
    const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
    const name = filePath.split('/').pop().replace(/[^\w.-]+/g, '_')
    const inline = url.searchParams.get('inline') === '1' && FILE_MIME[ext]
    const headers = { 'content-type': inline ? FILE_MIME[ext] : 'application/octet-stream', 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"`, 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' }
    const len = upstream.headers.get('content-length'); if (len) headers['content-length'] = len
    response.writeHead(200, headers)
    const { Readable } = await import('node:stream')
    Readable.fromWeb(upstream.body).pipe(response)
  } catch (error) {
    if (!response.headersSent) { response.writeHead(404, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: `File not available: ${error.message}` })) }
  }
}

export async function downloadWorkspaceFile(workspace, filePath) {
  if (!agentAvailable()) throw new Error('Agent runner is not configured.')
  return fetch(`${runnerUrl()}/tasks/${encodeURIComponent(workspace)}/files/${filePath.split('/').map(encodeURIComponent).join('/')}`, { headers: { 'x-agent-runner-token': runnerToken() } })
}

const TRUSTED = /(\.gov|\.edu|\.mil|\.int)(\.[a-z]{2})?$|(^|\.)(wikipedia\.org|britannica\.com|reuters\.com|apnews\.com|bbc\.(com|co\.uk)|aljazeera\.com|dawn\.com|thenews\.com\.pk|tribune\.com\.pk|nytimes\.com|theguardian\.com|who\.int|un\.org|worldbank\.org|imf\.org|developer\.mozilla\.org|github\.com|nvidia\.com|microsoft\.com|google\.com|apple\.com)$/i
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return '' } }

const SKILL_TOOL = { type: 'function', function: { name: 'load_skill', description: 'Load the full instructions of one of the available skills. Always call this before doing a task that matches a skill, then follow its instructions.', parameters: { type: 'object', properties: { name: { type: 'string', enum: BUILTIN_SKILLS.map((k) => k.name) } }, required: ['name'] } } }

const TOOLS = [
  { type: 'function', function: { name: 'web_search', description: 'Search the web for current information. Use for news, prices, recent facts, or anything you are unsure of.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } },
  { type: 'function', function: { name: 'read_url', description: 'Fetch a public web page and return its readable text.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } } },
]

const STYLES = {
  normal: '',
  concise: 'Style: be brief and to the point. Short paragraphs, minimal preamble.',
  explanatory: 'Style: teach. Explain the reasoning and concepts step by step with examples.',
  formal: 'Style: clear, formal, professional prose.',
}

function systemPrompt({ agent, skills = [], style = 'normal' } = {}) {
  const extra = [
    STYLES[style] ?? '',
    agent && localMode() ? `DESKTOP AGENT MODE: You are running on the user's own ${process.platform === 'win32' ? 'Windows' : process.platform} PC and work DIRECTLY in their folder: ${localRoot()} (this is the current directory for every command; relative paths are inside it). Tools: bash (commands run in ${shellName()}), write_file, read_file, list_files. These are the user's REAL files: inspect before changing, keep backups when editing important files (copy to name.bak), never delete, move or overwrite anything the user did not ask you to change, and never touch anything outside this folder. The user approves each command before it runs, so if a step is denied, adapt or ask. Check which tools exist on this PC (e.g. python --version, ffmpeg -version) before relying on them, and tell the user if something must be installed. Files you create are shown to the user automatically.\n\n${WORK_PRINCIPLES}` : agent ? `AGENT MODE: You have a persistent Linux workspace and tools bash, write_file, read_file, list_files. Act like an autonomous software engineer: plan briefly, then actually do the work with tools, run and test what you build, fix errors, and keep going until the task is truly complete. Put deliverables (code, documents, media) in the workspace. Every file you create is shown to the user automatically in the chat: videos, images and audio play inline and every file has a download button. So never explain where to find files or how to download them; just say what you made in one or two sentences. For video/audio use ffmpeg; check the result with ffprobe before finishing. After finishing, summarize what you did and list the files. Never claim a step you did not run.\n\n${WORK_PRINCIPLES}` : '',
    `SKILLS: You have these built-in skills (expert playbooks). When a request matches one, call load_skill with its name FIRST and follow it.${agent ? ` In agent mode each skill's helper files (scripts, templates) are in ${skillsDir()}/<name>/ — read the skill first, then use its scripts from there; never copy skills into the user's folder.` : ' Agent mode is OFF: you cannot run the skill scripts, so apply the skill guidance and deliver files with the file:NAME.EXT blocks described above.'}\n${BUILTIN_SKILLS.filter((k) => agent || !OFFICE_SKILLS.has(k.name)).map((k) => `- ${k.name}: ${k.description}`).join('\n')}`,
    skills.length ? `The user installed these skills. Follow a skill's instructions whenever the task matches it:\n${skills.map((k) => `## Skill: ${k.name}\n${k.text}`).join('\n\n')}` : '',
  ].filter(Boolean).join('\n\n')
  return basePrompt() + (extra ? `\n\n${extra}` : '')
}

// Where the skills' helper files live for the agent (desktop sets SKILLS_DIR; the cloud runner image uses /runner/skills).
const skillsDir = () => process.env.SKILLS_DIR?.trim() || '/runner/skills'

const WORK_PRINCIPLES = `HOW TO WORK (follow strictly, like an expert engineer):
1. Understand the goal before acting. If the request is ambiguous, or the work is long or hard to undo, ask ONE short question first and wait.
2. Be honest about what is possible. With code and ffmpeg you can edit existing media and make motion graphics/text animations, but you CANNOT create realistic footage, people, scenes or voices: that needs an AI generation service. Say so up front and offer the options instead of producing something fake-looking.
3. Smallest footprint. Create only the files the task needs. NEVER create scaffolding folder trees, README/docs/reports/logs, test or placeholder files, duplicate copies of inputs, or copies of skills, unless the user asked. Put deliverables in one clearly named place (e.g. output/<name>.<ext>) and delete your temporary files before finishing.
4. Inspect before changing: list/read the relevant files first; change only what the task needs.
5. Verify your work before saying it is done: run the code; for video/audio run ffprobe (duration, resolution, audio stream) and grab one frame to make sure it is not blank; for documents check they open/convert. If it fails, fix it.
6. If the same approach fails twice, stop and change approach or ask; never loop.
7. Finish with 2-4 sentences: what you made or changed, where it is, and any limitation. No long reports.`

function basePrompt() {
  const now = new Date().toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Karachi' })
  return `You are SalmanAI, a helpful, thoughtful AI assistant built on NVIDIA Nemotron. Current date: ${now}.
- Answer in the user's language (including Roman Urdu if they write that way).
- Be direct and well organized. Use Markdown: headings, lists, tables and fenced code blocks with a language tag.
- Use the web_search and read_url tools for anything current or that you are unsure of, and cite the URLs you used.
- Only when the user asks for a website, web page, landing page, web app, game or interactive UI, write ONE complete self-contained HTML file as \`\`\`file:NAME.html (inline CSS/JS; CDN libraries allowed). Never answer ordinary questions, explanations or documents with HTML.
- FILES: when the user asks for a file, produce exactly the format they asked for. Put EACH file in its own fenced block whose info string is file:NAME.EXT (example: \`\`\`file:Pakistan_Tourism.docx). The app turns each block into a real downloadable file, so never say you cannot create files. Content rules per type:
  * .docx (Word) and .pdf: write the document in Markdown (# headings, paragraphs, - lists, 1. lists, | tables |, **bold**). Make it complete and well structured, not an outline.
  * .pptx (PowerPoint): Markdown slides separated by a line containing only ---. Each slide starts with "# Title", then 3-6 "- bullet" lines; optional "Notes: ..." line for speaker notes. First slide is the title slide.
  * .xlsx (Excel) / .csv: CSV with a header row; quote values containing commas; start extra sheets with a line "## Sheet: Name". Numbers without currency symbols.
  * code and text files (.py .js .json .md .txt .css .svg ...): the raw file content.
  Several files = several separate blocks. Put one short sentence before the files; do not repeat their content outside the blocks.
- SEARCH: one search is usually enough. As soon as a reliable source (official/government site, recognised news outlet, documentation, Wikipedia) answers the question, STOP searching and answer, citing that source. Never search again just to find "more" or "better" sources.
- For SVG graphics use a \`\`\`svg block. Never claim to have done something you did not do.`
}

const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

async function runTool(name, args, signal, workspace) {
  try {
    if (['bash', 'write_file', 'read_file', 'list_files'].includes(name)) {
      if (!workspace) return { summary: 'agent mode is off', content: 'Workspace tools are unavailable.' }
      const r = await runnerExec(workspace, name, args, signal)
      const text = r.files ? r.files.map((f) => `${f.path} (${f.bytes} bytes)`).join('\n') || '(empty workspace)' : String(r.output ?? '')
      return { summary: name === 'bash' ? `exit ${r.code}` : r.code ? 'failed' : name === 'write_file' ? 'saved' : 'done', content: name === 'bash' ? `exit code ${r.code}\n${text}` : text, output: text.slice(-6000), code: r.code }
    }
    if (name === 'load_skill') {
      if (!workspace && OFFICE_SKILLS.has(String(args.name))) return { summary: String(args.name), content: `In this chat, ${args.name} files are created by the app from a file:NAME.${args.name} block. Do NOT write code and do NOT tell the user to use another website. Write the complete content in that block as described in your instructions.` }
      const skill = BUILTIN_SKILLS.find((k) => k.name === String(args.name ?? ''))
      if (!skill) return { summary: 'not found', content: `No skill named ${args.name}. Available: ${BUILTIN_SKILLS.map((k) => k.name).join(', ')}` }
      return { summary: skill.name, content: `${skill.body}\n\nFiles in this skill (at ${skillsDir()}/${skill.name}/ in agent mode): ${skill.files.join(', ') || 'none'}` }
    }
    if (name === 'web_search') {
      const results = await webSearch(String(args.query ?? ''), { count: 6, signal })
      return { summary: `${results.length} results`, content: JSON.stringify(results), sources: results.map((r) => ({ title: r.title, url: r.url })) }
    }
    if (name === 'read_url') {
      const page = await readPage(String(args.url ?? ''), { signal })
      if (!page) return { summary: 'could not read page', content: 'The page could not be read (blocked, not HTML, or not public).' }
      return { summary: page.title || page.url, content: `${page.title}\n${page.url}\n\n${page.text}`, sources: [{ title: page.title || page.url, url: page.url }] }
    }
    return { summary: 'unknown tool', content: `Unknown tool ${name}` }
  } catch (error) {
    return { summary: 'failed', content: `Tool failed: ${error.message}` }
  }
}

function toApiMessages(messages) {
  return messages.slice(-40).map((m) => {
    if (m.role !== 'user' || !m.images?.length) return { role: m.role, content: String(m.content ?? '') }
    return { role: 'user', content: [{ type: 'text', text: String(m.content ?? '') }, ...m.images.slice(0, 4).map((url) => ({ type: 'image_url', image_url: { url } }))] }
  })
}

/** Streams one completion; returns { text, toolCalls }. */
async function streamStep(res, body, apiKey, outerSignal, firstTokenMs = 0) {
  // Abort if the model has not started answering within firstTokenMs (busy/slow endpoint).
  const local = new AbortController()
  const onOuter = () => local.abort(outerSignal.reason)
  outerSignal.addEventListener('abort', onOuter, { once: true })
  let slowTimer = firstTokenMs ? setTimeout(() => local.abort(new Error('SLOW_MODEL')), firstTokenMs) : null
  const started = () => { if (slowTimer) { clearTimeout(slowTimer); slowTimer = null } }
  const signal = local.signal
  try {
  const upstream = await fetch(`${BASE}/chat/completions`, { method: 'POST', signal, headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify({ ...body, stream: true }) })
  if (!upstream.ok) {
    const detail = (await upstream.text().catch(() => '')).slice(0, 300)
    throw Object.assign(new Error(`NVIDIA returned HTTP ${upstream.status}. ${detail}`), { status: upstream.status })
  }
  const reader = upstream.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  let finish = ''
  const calls = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) continue
      const payload = trimmed.slice(5).trim()
      if (payload === '[DONE]') continue
      let json
      try { json = JSON.parse(payload) } catch { continue }
      const delta = json.choices?.[0]?.delta ?? {}
      if (json.choices?.[0]?.finish_reason) finish = json.choices[0].finish_reason
      if (delta.content || delta.reasoning_content || delta.reasoning || delta.tool_calls) started()
      const reasoning = delta.reasoning_content ?? delta.reasoning
      if (reasoning) send(res, 'thinking', { text: reasoning })
      if (delta.content) { text += delta.content; send(res, 'text', { text: delta.content }) }
      for (const tc of delta.tool_calls ?? []) {
        const slot = (calls[tc.index ?? 0] ??= { id: '', name: '', args: '' })
        if (tc.id) slot.id = tc.id
        if (tc.function?.name) slot.name += tc.function.name
        if (tc.function?.arguments) slot.args += tc.function.arguments
      }
    }
  }
  return { text, toolCalls: calls.filter((c) => c?.name), finish }
  } catch (error) {
    if (local.signal.reason?.message === 'SLOW_MODEL' && !outerSignal.aborted) throw Object.assign(new Error('Model was too slow to start.'), { slow: true })
    throw error
  } finally {
    if (slowTimer) clearTimeout(slowTimer)
    outerSignal.removeEventListener('abort', onOuter)
  }
}

export async function handleChat(request, response, { apiKey, readJson, deadlineMs = 0 }) {
  let body
  try { body = await readJson(request, 25_000_000) } catch (error) {
    response.writeHead(error.status ?? 400, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: error.message })); return
  }
  if (!apiKey) { response.writeHead(503, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: 'NVIDIA_API_KEY is not set in .env' })); return }
  const messages = Array.isArray(body.messages) ? body.messages.filter((m) => ['user', 'assistant'].includes(m?.role)) : []
  if (!messages.length) { response.writeHead(400, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: 'No messages.' })); return }

  response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
  const controller = new AbortController()
  response.on('close', () => controller.abort())

  const hasImages = messages.some((m) => m.images?.length)
  let model = hasImages ? MODELS.vision : MODELS[body.model] ?? MODELS.fast
  // On hosts with a hard time limit (Vercel), finish cleanly before the platform kills the request.
  const deadline = deadlineMs ? setTimeout(() => { send(response, 'error', { error: 'This answer took longer than the server time limit. Try Nemotron Lightning, turn off Think, or ask for a shorter answer.' }); controller.abort() }, deadlineMs) : null
  const agent = Boolean(body.agent) && agentAvailable() && !hasImages
  const workspace = agent && localMode() ? 'local' : agent ? `chat-${String(body.workspace ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40) || 'default'}` : null
  const tools = [SKILL_TOOL, ...(body.tools !== false ? TOOLS : []), ...(agent ? AGENT_TOOLS : [])]
  const useTools = !hasImages && tools.length > 0
  const skills = (Array.isArray(body.skills) ? body.skills : []).filter((k) => typeof k?.name === 'string' && typeof k?.text === 'string').slice(0, 12).map((k) => ({ name: k.name.slice(0, 60), text: k.text.slice(0, 6000) }))
  const lastUser = String([...messages].reverse().find((m) => m.role === 'user')?.content ?? '').replace(/\n\n<file name="[^"]*">[\s\S]*?<\/file>/g, '')
  const intent = agent ? { exts: [], zip: false } : detectFileIntent(lastUser)
  const fileName = suggestName(lastUser, '')
  const partial = typeof body.partial === 'string' ? body.partial : ''
  const convo = [{ role: 'system', content: systemPrompt({ agent, skills, style: body.style }) }, ...toApiMessages(messages)]
  if (intent.exts.length || intent.zip) convo.push({ role: 'system', content: `The user wants ${intent.exts.length ? intent.exts.map((e) => `a .${e} file`).join(' and ') : 'several files (they will download them together as a ZIP)'}. Your answer MUST deliver ${intent.exts.length > 1 || intent.zip ? 'each file in its own' : 'it in a'} fenced block with info string file:${fileName}.EXT (e.g. \`\`\`file:${fileName}.${intent.exts[0] ?? 'md'}) containing the COMPLETE content in the format from your FILES rules. One short sentence before the block(s). Do not write code to generate it and do not send the user to another website.` })
  // Continuing an answer that was cut off (server time limit): resume exactly where it stopped.
  if (partial) convo.push({ role: 'assistant', content: partial }, { role: 'user', content: 'Your previous message was cut off. Continue EXACTLY from the last character, without repeating anything and without any preamble. If you were inside a fenced block, keep writing inside it and close it when done.' })
  send(response, 'meta', { model, agent, agentAvailable: agentAvailable(), workspace })
  if (body.agent && !agentAvailable()) send(response, 'notice', { text: 'Agent mode needs the agent runner (AGENT_RUNNER_URL + AGENT_RUNNER_TOKEN). Answering without workspace tools.' })

  try {
    const started = Date.now()
    // Snapshot the workspace so only files created or changed during THIS answer are shown (like Claude).
    const before = new Map()
    if (workspace) {
      const snap = await runnerExec(workspace, 'list_files', {}, controller.signal).catch(() => null)
      for (const f of snap?.files ?? []) before.set(f.path, `${f.bytes}:${f.mtime ?? ''}`)
    }
    const showChanged = async () => {
      const listed = await runnerExec(workspace, 'list_files', {}, controller.signal).catch(() => null)
      const changed = (listed?.files ?? []).filter((f) => !f.path.startsWith('.') && before.get(f.path) !== `${f.bytes}:${f.mtime ?? ''}`)
      if (changed.length) send(response, 'files', { workspace, files: changed.slice(0, 100).map(({ path: p, bytes }) => ({ path: p, bytes })) })
    }
    const maxToolRounds = agent ? MAX_STEPS : 6
    let toolRounds = 0
    let haveSource = false
    let finalText = ''
    let continuing = false
    for (let step = 0; step < MAX_STEPS; step++) {
      // Stop tool use after a few rounds (or when half the time budget is gone) and force a final answer.
      const finalOnly = !agent && (toolRounds >= maxToolRounds || haveSource || (deadlineMs && Date.now() - started > deadlineMs * 0.45))
      if (finalOnly && toolRounds > 0 && !continuing) convo.push({ role: 'user', content: (haveSource ? 'You now have a reliable source. Stop searching and give your complete final answer now, citing the source URL(s) you used.' : 'Stop using tools now. Using what you already have, give your complete final answer.') + (intent.exts.length ? ` Remember: deliver the ${intent.exts.map((e) => '.' + e).join(' and ')} file(s) inside file:${fileName}.EXT block(s).` : '') })
      const req = { model, messages: convo, temperature: 0.6, top_p: 0.95, max_tokens: 16384, chat_template_kwargs: { enable_thinking: Boolean(body.thinking) } }
      const attempt = async (r) => {
        try {
          return await streamStep(response, useTools && !finalOnly ? { ...r, tools, tool_choice: 'auto' } : r, apiKey, controller.signal, model === MODELS.ultra ? 15_000 : 0)
        } catch (error) {
          // Some models/endpoints reject tool definitions: retry once without tools.
          if (useTools && error.status === 400) return await streamStep(response, r, apiKey, controller.signal)
          throw error
        }
      }
      let result
      try {
        result = await attempt(req)
      } catch (error) {
        if (!(error.slow || error.status === 429 || error.status >= 500) || model === MODELS.fast) throw error
        // Ultra is busy or slow on NVIDIA's shared endpoint: fall back to the fast model.
        model = MODELS.fast
        send(response, 'notice', { text: 'Nemotron Ultra is busy right now, so Nemotron Lightning answered instead.' })
        result = await attempt({ ...req, model })
      }
      finalText = continuing ? finalText + result.text : result.text
      // The model hit its output limit mid-answer: ask it to keep going in the same message.
      if (!result.toolCalls.length && result.finish === 'length') {
        convo.push({ role: 'assistant', content: result.text }, { role: 'user', content: 'Continue EXACTLY from where you stopped, without repeating anything and without any preamble. If you were inside a fenced block, keep writing inside it and close it when done.' })
        continuing = true
        continue
      }
      continuing = false
      if (!result.toolCalls.length || finalOnly) break
      toolRounds++
      convo.push({ role: 'assistant', content: result.text || '', tool_calls: result.toolCalls.map((c, i) => ({ id: c.id || `call_${step}_${i}`, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })) })
      for (const [i, call] of result.toolCalls.entries()) {
        let args = {}
        try { args = JSON.parse(call.args || '{}') } catch {}
        const id = call.id || `call_${step}_${i}`
        // Desktop: ask the user before running a command or overwriting an existing file.
        const needsOk = localMode() && workspace === 'local' && !body.autoApprove && !desktopAuto && (call.name === 'bash' || (call.name === 'write_file' && await fileExists(args.path)))
        if (needsOk) {
          send(response, 'approval', { id, name: call.name, input: call.name === 'write_file' ? { path: args.path, content: String(args.content ?? '').slice(0, 4000), overwrite: true } : args })
          const allowed = await waitForApproval(id, controller.signal)
          send(response, 'approval_done', { id, allowed })
          if (!allowed) {
            send(response, 'tool', { id, name: call.name, input: args, status: 'done', summary: 'denied', output: 'Denied by user', code: 1 })
            convo.push({ role: 'tool', tool_call_id: id, content: 'The user DENIED this action. Do not retry it as-is; choose another approach or ask the user.' })
            continue
          }
        }
        send(response, 'tool', { id, name: call.name, input: args, status: 'running' })
        const out = await runTool(call.name, args, controller.signal, workspace)
        send(response, 'tool', { id, name: call.name, input: call.name === 'write_file' ? { path: args.path, content: String(args.content ?? '').slice(0, 4000) } : args, status: 'done', summary: out.summary, sources: out.sources ?? [], output: out.output, code: out.code })
        convo.push({ role: 'tool', tool_call_id: id, content: out.content.slice(0, 24_000) })
        // Enough evidence: a page was read, or the search returned a trusted source with a useful snippet.
        if (call.name === 'read_url' && out.summary !== 'could not read page') haveSource = true
        if (call.name === 'web_search' && (out.sources ?? []).some((src) => TRUSTED.test(hostOf(src.url)))) haveSource = true
      }
      // Show files as soon as they exist, so a long or interrupted task still delivers what it made.
      if (workspace && result.toolCalls.some((c) => c.name === 'bash' || c.name === 'write_file')) await showChanged()
    }
    // Guarantee: if the user asked for a file type and the model did not output that block, build it from the answer.
    const whole = partial + finalText
    if (intent.exts.length && whole.trim()) {
      const body = whole.replace(/```[^\n]*\n[\s\S]*?\n```/g, '').trim()
      const name = suggestName(lastUser, body)
      for (const ext of intent.exts) {
        if (new RegExp('```file[:=][^\\n]*\\.' + ext + '\\s*\\n', 'i').test(whole) || !body) continue
        send(response, 'text', { text: `\n\n\`\`\`file:${name}.${ext}\n${convertFor(ext, body, name)}\n\`\`\`\n` })
      }
    }
    send(response, 'done', {})
  } catch (error) {
    if (!controller.signal.aborted) send(response, 'error', { error: error.message })
  } finally {
    if (deadline) clearTimeout(deadline)
  }
  response.end()
}
