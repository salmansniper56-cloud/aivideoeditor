// The admin coding agent: you chat with it on the Admin page and it reads, changes and checks
// FrameCut's own code while you watch. Every file it changes is backed up first, so any turn can be undone.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { models } from '../autoedit/nim.mjs'
import { LEARNING_DIR } from '../learning/store.mjs'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ENDPOINT = process.env.NIM_BASE_URL?.replace(/\/$/, '') || 'https://integrate.api.nvidia.com/v1'
const BACKUP_DIR = path.join(LEARNING_DIR, 'admin-backups')
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.autoedit-data', '.framecut-learning'])
// Set ADMIN_MAX_STEPS=0 for an uninterrupted local agent turn. A positive value
// remains useful when an owner wants a predictable time/cost boundary.
const configuredMaxSteps = Number(process.env.ADMIN_MAX_STEPS || 0)
const MAX_STEPS = Number.isFinite(configuredMaxSteps) && configuredMaxSteps > 0 ? configuredMaxSteps : Infinity
const MAX_RESULT = 14_000

export const adminModel = () => process.env.ADMIN_MODEL || models.director

// Speed presets for the admin page. "fast" uses a small model, "deep" lets the big model reason first (slowest).
export const SPEEDS = {
  fast: { label: 'Fast', model: () => process.env.ADMIN_FAST_MODEL || models.directorFallback, thinking: false },
  balanced: { label: 'Balanced', model: adminModel, thinking: false },
  deep: { label: 'Deep (slowest)', model: adminModel, thinking: true },
}
export const speedModel = (speed) => (SPEEDS[speed] ?? SPEEDS.balanced).model()

// ------------------------------------------------------------------ paths

function resolveInProject(p) {
  const rel = String(p ?? '').trim().replace(/^[/\\]+/, '').replace(/\\/g, '/')
  const abs = path.resolve(ROOT, rel || '.')
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) throw new Error(`"${p}" is outside the FrameCut project.`)
  const relative = path.relative(ROOT, abs).replace(/\\/g, '/')
  // Real secrets never leave this computer: .env holds your API keys and the model runs on NVIDIA's servers.
  if (/(^|\/)\.env($|\.(?!example$))/.test(relative)) throw new Error('.env files hold your API keys and are not shared with the model. Edit .env yourself; .env.example is readable.')
  return { abs, rel: relative || '.' }
}

async function listTree(dir = '.', depth = 0, maxDepth = 4, out = []) {
  const { abs, rel } = resolveInProject(dir)
  let entries = []
  try {
    entries = await readdir(abs, { withFileTypes: true })
  } catch {
    return out
  }
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const child = rel === '.' ? entry.name : `${rel}/${entry.name}`
    if (entry.isDirectory()) {
      out.push(`${'  '.repeat(depth)}${entry.name}/`)
      if (depth < maxDepth) await listTree(child, depth + 1, maxDepth, out)
    } else {
      const size = (await stat(path.join(abs, entry.name)).catch(() => ({ size: 0 }))).size
      out.push(`${'  '.repeat(depth)}${entry.name} (${size > 1024 ? `${Math.round(size / 1024)}KB` : `${size}B`})`)
    }
    if (out.length > 400) break
  }
  return out
}

// ------------------------------------------------------------------ system prompt

async function systemPrompt() {
  const tree = (await listTree('.', 0, 3)).join('\n')
  const readme = await readFile(path.join(ROOT, 'README.md'), 'utf8').catch(() => '')
  return `You are the FrameCut admin agent: a senior full-stack engineer embedded in the FrameCut project, talking live with the project's owner (the admin). FrameCut is an AI video/photo editor: React 19 + TypeScript + Vite frontend in src/, Node.js ESM API server in server/ (AI auto-edit pipeline with NVIDIA NIM models and FFmpeg in server/autoedit/, self-learning loop in server/learning/, you live in server/admin/).

Be direct and complete. Answer any question the admin asks — about this code, video editing, AI models, business ideas, anything — and give your honest opinion. When the admin asks for a change or a new feature, DO IT NOW in this turn: look at the relevant files, make the edits, check them, and report what you changed. Don't stop to ask permission for code changes; ask only when the request is genuinely ambiguous. Prefer small precise edits that match the existing style. You may create new files, components, routes, and npm dependencies when needed (run npm install for new packages).

TOOLS — write these tags in your reply; they run when your message ends and you get the results in the next message. You can use several per message. Paths are relative to the project root.
<list_files path="src"/>                     list a folder (recursive, 4 levels)
<read_file path="src/App.tsx"/>              read a file with line numbers; add start="100" end="250" for part of a big file
<search_code pattern="LOOK_FILTERS" path="server"/>   regex search (path optional)
<edit_file path="server/autoedit/render.mjs">
<search>
exact existing lines (must match once, copied exactly, including indentation)
</search>
<replace>
the new lines
</replace>
</edit_file>
<write_file path="src/new/Thing.tsx">
full file content (creates or overwrites)
</write_file>
<run_command>npm install some-package</run_command>   shell command in the project folder (Windows: cmd syntax). The admin may need to approve it.
<api_logs/>                                   last lines printed by the FrameCut API server

Rules for tools: always read a file before editing it. Never wrap tags in markdown code fences. After edits, FrameCut automatically syntax-checks .mjs files and type-checks TypeScript and sends you the errors — fix them before finishing. Server code changes restart the API server automatically; frontend changes hot-reload in the browser. When you are done, reply WITHOUT any tool tags, summarising what changed and how the admin can try it. Format chat replies in Markdown.\n\nWork fast: request every file you need in ONE message (several read_file tags at once), make all related edits in one message, and keep explanations short until the end. Reply in the same language the admin writes in (English, Urdu or Roman Urdu). Messages marked [admin message while you were working] arrive mid-task: take them into account (a question gets a one-line answer in your next reply; a new instruction gets done) and keep going.

Project files:
${tree}

README (for context):
${readme.slice(0, 6000)}`
}

// ------------------------------------------------------------------ action parsing

const ACTION_RE = /<(list_files|read_file|search_code|api_logs)\b([^>]*?)\/>|<edit_file\b([^>]*)>\s*<search>\n?([\s\S]*?)\n?<\/search>\s*<replace>\n?([\s\S]*?)\n?<\/replace>\s*<\/edit_file>|<write_file\b([^>]*)>\n?([\s\S]*?)\n?<\/write_file>|<run_command>([\s\S]*?)<\/run_command>/g

const attr = (text, name) => text?.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`))?.[1]

export function parseActions(text) {
  const actions = []
  for (const m of text.matchAll(ACTION_RE)) {
    if (m[1]) actions.push({ type: m[1], path: attr(m[2], 'path'), pattern: attr(m[2], 'pattern'), start: Number(attr(m[2], 'start')) || undefined, end: Number(attr(m[2], 'end')) || undefined })
    else if (m[3] !== undefined) actions.push({ type: 'edit_file', path: attr(m[3], 'path'), search: m[4], replace: m[5] })
    else if (m[6] !== undefined) actions.push({ type: 'write_file', path: attr(m[6], 'path'), content: m[7] })
    else if (m[8] !== undefined) actions.push({ type: 'run_command', command: m[8].trim() })
  }
  return actions
}

// ------------------------------------------------------------------ command runner

export function runShell(command, { timeoutMs = 300_000, signal } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd: ROOT, shell: true, windowsHide: true, env: process.env })
    let output = ''
    const add = (d) => {
      output += d
      if (output.length > 200_000) output = output.slice(-100_000)
    }
    child.stdout.on('data', add)
    child.stderr.on('data', add)
    const kill = () => child.kill()
    const timer = setTimeout(kill, timeoutMs)
    signal?.addEventListener('abort', kill)
    child.on('error', (error) => add(String(error.message)))
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', kill)
      resolve({ code, output: output.trim() })
    })
  })
}

const trim = (text, max = MAX_RESULT) => (text.length > max ? `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]` : text)

// ------------------------------------------------------------------ tool execution

async function backup(turn, abs, rel) {
  if (turn.files.some((f) => f.path === rel)) return
  const existed = existsSync(abs)
  const backupFile = path.join(BACKUP_DIR, turn.id, rel)
  if (existed) {
    await mkdir(path.dirname(backupFile), { recursive: true })
    await copyFile(abs, backupFile)
  }
  turn.files.push({ path: rel, existed, backupFile })
}

async function execute(action, ctx) {
  const { turn } = ctx
  switch (action.type) {
    case 'list_files': {
      const lines = await listTree(action.path || '.', 0, 4)
      return { ok: true, summary: `Listed ${action.path || '.'}`, result: lines.join('\n') || '(empty)' }
    }
    case 'read_file': {
      const { abs, rel } = resolveInProject(action.path)
      const text = await readFile(abs, 'utf8')
      const lines = text.split('\n')
      const start = Math.max(1, action.start ?? 1)
      const end = Math.min(lines.length, action.end ?? Math.min(lines.length, start + 599))
      const body = lines.slice(start - 1, end).map((l, i) => `${String(start + i).padStart(4)}| ${l}`).join('\n')
      const more = end < lines.length ? `\n…(${lines.length} lines total; read more with start="${end + 1}")` : ''
      return { ok: true, summary: `Read ${rel}${start > 1 || end < lines.length ? ` (lines ${start}-${end})` : ''}`, result: trim(body) + more }
    }
    case 'search_code': {
      if (!action.pattern) throw new Error('search_code needs pattern="..."')
      const re = new RegExp(action.pattern, 'i')
      const hits = []
      const walk = async (dir) => {
        for (const entry of await readdir(path.join(ROOT, dir), { withFileTypes: true }).catch(() => [])) {
          if (SKIP_DIRS.has(entry.name) || /^\.env/.test(entry.name) && entry.name !== '.env.example') continue
          const rel = dir === '.' ? entry.name : `${dir}/${entry.name}`
          if (entry.isDirectory()) await walk(rel)
          else if (/\.(m?[jt]sx?|css|html|json|md)$/.test(entry.name) && entry.name !== 'package-lock.json') {
            const lines = (await readFile(path.join(ROOT, rel), 'utf8')).split('\n')
            lines.forEach((line, i) => {
              if (hits.length < 150 && re.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 200)}`)
            })
          }
        }
      }
      await walk(resolveInProject(action.path || '.').rel)
      return { ok: true, summary: `Searched for /${action.pattern}/ (${hits.length} hits)`, result: hits.join('\n') || 'No matches.' }
    }
    case 'edit_file': {
      const { abs, rel } = resolveInProject(action.path)
      const text = await readFile(abs, 'utf8')
      // Tolerate Windows line endings in the file.
      const crlf = text.includes('\r\n')
      const norm = crlf ? text.replace(/\r\n/g, '\n') : text
      const count = norm.split(action.search).length - 1
      if (count !== 1) throw new Error(`The <search> text was found ${count} times in ${rel}; it must match exactly once. Read the file again and copy the lines exactly.`)
      await backup(turn, abs, rel)
      let next = norm.replace(action.search, () => action.replace)
      if (crlf) next = next.replace(/\n/g, '\r\n')
      await writeFile(abs, next)
      ctx.changed.add(rel)
      const added = action.replace.split('\n').length
      const removed = action.search.split('\n').length
      return { ok: true, summary: `Edited ${rel} (−${removed} +${added} lines)`, result: 'Edit applied.', file: rel, diff: { search: action.search, replace: action.replace } }
    }
    case 'write_file': {
      const { abs, rel } = resolveInProject(action.path)
      if (rel.split('/').some((part) => SKIP_DIRS.has(part))) throw new Error(`Writing inside ${rel.split('/')[0]} is not supported.`)
      await backup(turn, abs, rel)
      await mkdir(path.dirname(abs), { recursive: true })
      await writeFile(abs, action.content.endsWith('\n') ? action.content : `${action.content}\n`)
      ctx.changed.add(rel)
      return { ok: true, summary: `${turn.files.find((f) => f.path === rel)?.existed ? 'Rewrote' : 'Created'} ${rel} (${action.content.split('\n').length} lines)`, result: 'File written.', file: rel, diff: { search: '', replace: action.content } }
    }
    case 'run_command': {
      const allowed = await ctx.approve(action.command)
      if (!allowed) return { ok: false, summary: `Command declined: ${action.command}`, result: 'The admin declined to run this command.' }
      const { code, output } = await runShell(action.command, { signal: ctx.signal })
      if (/npm (i|install|uninstall|remove)\b/.test(action.command)) ctx.changed.add('package.json')
      return { ok: code === 0, summary: `Ran \`${action.command}\` (exit ${code})`, result: trim(`exit code ${code}\n${output}`, 8000) }
    }
    case 'api_logs':
      return { ok: true, summary: 'Read API server logs', result: ctx.apiLogs() || '(no output yet)' }
    default:
      throw new Error(`Unknown tool ${action.type}`)
  }
}

/** Fast syntax check for changed server files (every step). Returns text for the model, or ''. */
async function quickChecks(changed, signal) {
  const out = []
  for (const rel of changed) {
    if (/\.m?js$/.test(rel) && existsSync(path.join(ROOT, rel))) {
      const { code, output } = await runShell(`"${process.execPath}" --check "${rel}"`, { timeoutMs: 30_000, signal })
      if (code !== 0) out.push(`node --check ${rel} FAILED:\n${output}`)
    }
  }
  return out.join('\n\n')
}

/** TypeScript check (slow, so it runs once when the agent says it's finished). Returns text for the model, or ''. */
async function typeCheck(signal) {
  if (!existsSync(path.join(ROOT, 'node_modules/typescript/bin/tsc'))) return ''
  const { code, output } = await runShell(`"${process.execPath}" node_modules/typescript/bin/tsc --noEmit --pretty false`, { timeoutMs: 180_000, signal })
  return code === 0 ? '' : `TypeScript errors (npm run typecheck):\n${trim(output, 6000)}`
}

// ------------------------------------------------------------------ model streaming

async function streamModel(messages, emit, signal, speed = 'balanced') {
  const preset = SPEEDS[speed] ?? SPEEDS.balanced
  const model = preset.model()
  const apiKey = process.env.NVIDIA_API_KEY?.trim()
  if (!apiKey) throw new Error('NVIDIA_API_KEY is not configured in .env.')
  const thinking = preset.thinking
  const response = await fetch(`${ENDPOINT}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ model, messages, max_tokens: Number(process.env.ADMIN_MAX_TOKENS || 16384), temperature: 0.4, top_p: 0.95, stream: true, chat_template_kwargs: { enable_thinking: thinking } }),
    signal,
  })
  if (!response.ok) throw new Error(`${model} returned HTTP ${response.status}: ${(await response.text().catch(() => '')).slice(0, 300)}`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let inThink = false
  let pending = '' // holds a possible partial <think> / </think> tag between chunks
  const route = (text) => {
    pending += text
    while (pending) {
      const tag = inThink ? '</think>' : '<think>'
      const idx = pending.indexOf(tag)
      if (idx >= 0) {
        const part = pending.slice(0, idx)
        if (part) inThink ? emit('thinking', { text: part }) : ((content += part), emit('delta', { text: part }))
        pending = pending.slice(idx + tag.length)
        inThink = !inThink
        continue
      }
      // Keep a short tail in case a tag is split across chunks.
      const keep = Math.min(pending.length, tag.length - 1)
      const safe = pending.slice(0, pending.length - keep)
      if (safe) inThink ? emit('thinking', { text: safe }) : ((content += safe), emit('delta', { text: safe }))
      pending = pending.slice(pending.length - keep)
      break
    }
  }
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') continue
      let chunk
      try {
        chunk = JSON.parse(data)
      } catch {
        continue
      }
      const delta = chunk.choices?.[0]?.delta ?? {}
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) emit('thinking', { text: delta.reasoning_content })
      if (typeof delta.content === 'string' && delta.content) route(delta.content)
    }
  }
  if (pending) inThink ? emit('thinking', { text: pending }) : ((content += pending), emit('delta', { text: pending }))
  return content
}

// ------------------------------------------------------------------ one chat turn

/**
 * Run one admin message to completion: stream the model, run its tools, feed results back, repeat.
 * emit(event, data) streams progress to the browser.
 */
export async function runTurn({ chat, text, emit, signal, approve, apiLogs, restartApi, speed = 'balanced', inbox = [] }) {
  const turn = { id: `u${Date.now().toString(36)}`, files: [], at: new Date().toISOString() }
  chat.messages.push({ role: 'user', content: text, turnId: turn.id, at: turn.at })
  emit('turn', { turnId: turn.id, at: turn.at, model: speedModel(speed) })

  const history = chat.messages.slice(-60).map((m) => ({ role: m.role, content: m.role === 'tool' ? `[tool results]\n${m.content}` : m.content }))
  // NIM chat templates expect user/assistant alternation: tool results go back as user messages.
  const convo = [{ role: 'system', content: await systemPrompt() }]
  const add = (role, content) => {
    const last = convo[convo.length - 1]
    if (last.role === role && role !== 'system') last.content += `\n\n${content}`
    else convo.push({ role, content })
  }
  for (const m of history) add(m.role === 'tool' ? 'user' : m.role, m.content)
  const serverChanged = new Set()
  let tsDirty = false

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      if (signal.aborted) break
      // Messages the admin sent while the agent was working.
      while (inbox.length) {
        const note = inbox.shift()
        chat.messages.push({ role: 'user', side: true, content: note, turnId: turn.id, at: new Date().toISOString() })
        add('user', `[admin message while you were working]\n${note}`)
      }
      emit('assistant_start', { step })
      const reply = await streamModel(convo, emit, signal, speed)
      chat.messages.push({ role: 'assistant', content: reply, turnId: turn.id, at: new Date().toISOString() })
      add('assistant', reply)
      const actions = parseActions(reply)
      if (!actions.length) {
        if (inbox.length) continue // answer the admin's new message before finishing
        if (tsDirty && !signal.aborted) {
          tsDirty = false
          emit('tool_start', { type: 'check', label: 'Type-checking the app' })
          const problems = await typeCheck(signal)
          emit('tool_end', { type: 'check', label: 'Type-checking the app', ok: !problems, summary: problems ? 'TypeScript errors found — fixing' : 'Type check passed', output: problems ? problems.slice(0, 4000) : undefined })
          if (problems) {
            const msg = `### automatic type check FAILED — fix these before finishing:\n${problems}`
            chat.messages.push({ role: 'tool', content: msg, turnId: turn.id, at: new Date().toISOString() })
            add('user', `[tool results]\n${msg}`)
            continue
          }
        }
        break
      }

      const ctx = { turn, changed: new Set(), signal, approve: (command) => approve(command), apiLogs }
      const runOne = async (action) => {
        const label = action.type === 'run_command' ? action.command : action.path || action.pattern || ''
        emit('tool_start', { type: action.type, label })
        let result
        try {
          result = await execute(action, ctx)
        } catch (error) {
          result = { ok: false, summary: `${action.type} ${label} failed`, result: `ERROR: ${error.message}` }
        }
        emit('tool_end', { type: action.type, label, ok: result.ok, summary: result.summary, file: result.file, diff: result.diff, output: action.type === 'run_command' ? result.result.slice(0, 4000) : undefined })
        return `### ${action.type} ${label}\n${result.result}`
      }
      // Reading is safe to do in parallel; changes run one by one in order.
      const readOnly = actions.every((a) => ['read_file', 'list_files', 'search_code', 'api_logs'].includes(a.type))
      const results = readOnly ? await Promise.all(actions.map(runOne)) : []
      if (!readOnly) for (const action of actions) if (!signal.aborted) results.push(await runOne(action))

      if (ctx.changed.size) {
        if ([...ctx.changed].some((rel) => /\.tsx?$/.test(rel))) tsDirty = true
        const problems = await quickChecks(ctx.changed, signal)
        if (problems) {
          emit('tool_start', { type: 'check', label: 'Checking the code' })
          emit('tool_end', { type: 'check', label: 'Checking the code', ok: false, summary: 'Syntax errors found — fixing', output: problems.slice(0, 4000) })
        }
        results.push(problems ? `### automatic checks FAILED — fix these:\n${problems}` : '### automatic syntax check: passed')
        for (const rel of ctx.changed) if (/^server\//.test(rel) || rel === 'package.json') serverChanged.add(rel)
        emit('files', { turnId: turn.id, files: turn.files.map((f) => f.path) })
      }
      const toolMsg = results.join('\n\n')
      chat.messages.push({ role: 'tool', content: trim(toolMsg, 30_000), turnId: turn.id, at: new Date().toISOString() })
      add('user', `[tool results]\n${trim(toolMsg, 30_000)}`)
      if (step === MAX_STEPS - 1) emit('delta', { text: '\n\n_(Stopped after the maximum number of steps. Say "continue" to keep going.)_' })
    }
  } finally {
    if (turn.files.length) chat.turns = [...(chat.turns ?? []), turn].slice(-100)
    const needsRestart = [...serverChanged].some((rel) => !rel.startsWith('server/admin/'))
    if (needsRestart) {
      emit('tool_start', { type: 'restart', label: 'Restarting the API server' })
      await restartApi()
      emit('tool_end', { type: 'restart', label: 'Restarting the API server', ok: true, summary: 'API server restarted with the new code' })
    }
    if ([...serverChanged].some((rel) => rel.startsWith('server/admin/'))) emit('notice', { text: 'The admin agent changed its own code. Restart `npm run admin` to load it.' })
  }
  return turn
}

/**
 * Answer a question the admin asks while the agent is busy, using the fast model and a summary of progress.
 * Returns the answer text.
 */
export async function quickAnswer({ question, task, progress, recentText, signal }) {
  const apiKey = process.env.NVIDIA_API_KEY?.trim()
  if (!apiKey) throw new Error('NVIDIA_API_KEY is not configured in .env.')
  const model = SPEEDS.fast.model()
  const response = await fetch(`${ENDPOINT}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      max_tokens: 500,
      temperature: 0.3,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: 'system', content: 'You give the FrameCut admin a quick status update while the coding agent keeps working. Answer in 1-4 short sentences, in the same language the admin used (English, Urdu or Roman Urdu). Base it only on the progress log. If the admin gave a new instruction, say the agent will pick it up on its next step.' },
        { role: 'user', content: JSON.stringify({ adminAsks: question, originalTask: task, progressSoFar: progress, agentLatestText: recentText }) },
      ],
    }),
    signal,
  })
  if (!response.ok) throw new Error(`${model} returned HTTP ${response.status}`)
  const json = await response.json()
  return String(json.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
}

/** Undo every file change made in one turn. */
export async function undoTurn(chat, turnId) {
  const turn = (chat.turns ?? []).find((t) => t.id === turnId)
  if (!turn) throw Object.assign(new Error('Nothing to undo for this message.'), { status: 404 })
  if (turn.undone) throw Object.assign(new Error('Already undone.'), { status: 409 })
  for (const file of turn.files) {
    const abs = path.join(ROOT, file.path)
    if (file.existed) await copyFile(file.backupFile, abs)
    else await rm(abs, { force: true })
  }
  turn.undone = true
  return turn
}
