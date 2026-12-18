import { createServer } from 'node:http'
import { appendFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const port = Number(process.env.PORT || 8080)
const root = path.resolve(process.env.WORKSPACE_ROOT || '/workspaces')
const token = process.env.AGENT_RUNNER_TOKEN?.trim()
const nimBase = (process.env.NIM_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '')
const nimKey = process.env.NVIDIA_API_KEY?.trim()
const model = process.env.AGENT_MODEL?.trim() || process.env.NVIDIA_MODEL_ID?.trim() || 'nvidia/nemotron-3-ultra-550b-a55b'
const rawMaxActions = Number(process.env.AGENT_MAX_ACTIONS || 0)
const maxActions = Number.isFinite(rawMaxActions) && rawMaxActions > 0 ? rawMaxActions : Infinity
const skillsRoot = path.resolve(process.env.SKILLS_ROOT || path.join(process.cwd(), 'skills'))

function send(res, status, body) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
function sendFile(res, source, name) { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${name.replace(/[^a-zA-Z0-9._-]/g, '_')}"`, 'cache-control': 'no-store' }); res.end(source) }
function isRecord(value) { return typeof value === 'object' && value !== null && !Array.isArray(value) }
async function body(req, limit = 1_000_000) { const parts = []; let size = 0; for await (const part of req) { size += part.length; if (size > limit) throw new Error('Request is too large.'); parts.push(part) } return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}') }
function taskDirectory(id) { if (!/^[a-z0-9][a-z0-9-]{2,80}$/i.test(id)) throw new Error('Invalid task id.'); const dir = path.resolve(root, id); if (!dir.startsWith(root + path.sep)) throw new Error('Invalid workspace.'); return dir }
function inside(workspace, candidate = '.') { const resolved = path.resolve(workspace, String(candidate).replace(/^[/\\]+/, '')); if (resolved !== workspace && !resolved.startsWith(workspace + path.sep)) throw new Error('Path is outside the workspace.'); return resolved }
async function command(workspace, value) { return await new Promise((resolve) => { const child = spawn(value, { cwd: workspace, shell: true, windowsHide: true, env: { ...process.env, HOME: workspace, npm_config_cache: path.join(workspace, '.npm-cache') } }); let output = ''; const add = (data) => { output += data; if (output.length > 80_000) output = output.slice(-80_000) }; child.stdout.on('data', add); child.stderr.on('data', add); const timer = setTimeout(() => child.kill(), Number(process.env.AGENT_COMMAND_TIMEOUT_MS || 300_000)); child.on('close', (code) => { clearTimeout(timer); resolve({ code, output: output.trim() || '(no output)' }) }); child.on('error', (error) => { clearTimeout(timer); resolve({ code: 1, output: error.message }) }) }) }
async function skills() { const entries = await readdir(skillsRoot, { withFileTypes: true }).catch(() => []); const loaded = []; for (const entry of entries) { if (!entry.isDirectory()) continue; const file = path.join(skillsRoot, entry.name, 'SKILL.md'); const text = await readFile(file, 'utf8').catch(() => ''); if (text) loaded.push({ name: entry.name, text: text.slice(0, 3500) }) } return loaded }
// Files the user cares about: skip dependency/cache folders (pip, npm, venvs) and list newest first,
// so an output like video.mp4 is never buried under thousands of library files.
const SKIP_DIRS = new Set(['node_modules', '.git', '.npm-cache', '.cache', '.local', '.npm', '.config', '__pycache__', 'venv', '.venv', 'env', 'site-packages', 'dist-packages', '.framecut-agent', '.ipython', '.mozilla'])
async function artifacts(workspace) { const result = []; const walk = async (dir, prefix = '', depth = 0) => { if (depth > 6) return; for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) { if (entry.isDirectory() && (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.') || entry.name.endsWith('.dist-info') || entry.name.endsWith('.egg-info'))) continue; const rel = prefix ? `${prefix}/${entry.name}` : entry.name; const absolute = path.join(dir, entry.name); if (entry.isDirectory()) await walk(absolute, rel, depth + 1); else if (entry.isFile() && !/\.(pyc|pyo)$/.test(entry.name)) { const info = await stat(absolute).catch(() => null); if (info && info.size <= 1024 * 1024 * 1024) result.push({ path: rel, bytes: info.size, mtime: info.mtimeMs }) } if (result.length >= 2000) return } }; await walk(workspace); return result.sort((a, b) => b.mtime - a.mtime).slice(0, 300).map(({ path: p, bytes, mtime }) => ({ path: p, bytes, mtime: Math.round(mtime) })) }

const instructions = `You are FrameCut Agent, a persistent software and media-production worker inside an isolated Linux workspace. Complete the user's task using tools and verify your result. You can inspect files, write files, and execute terminal commands. The workspace is disposable; do not read or write outside it, do not attempt to find credentials, and never claim work that was not completed. Use commands to install packages or download public dependencies when needed. Before destructive or external publishing actions, stop and return a finish action explaining approval is required. Work until the task is done; do not stop merely because it is multi-step. Respond ONLY with one JSON object: {"action":"list|read|write|command|finish","path":"relative path when needed","content":"for write","command":"for command","summary":"short explanation"}.`

async function nextAction(messages) {
  const response = await fetch(`${nimBase}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${nimKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ model, messages, temperature: 0.25, max_tokens: 2400, chat_template_kwargs: { enable_thinking: false } }) })
  if (!response.ok) throw new Error(`NVIDIA NIM returned HTTP ${response.status}.`)
  const content = String((await response.json()).choices?.[0]?.message?.content ?? '')
  const start = content.indexOf('{'); const end = content.lastIndexOf('}')
  const result = JSON.parse(content.slice(start, end + 1))
  if (!isRecord(result) || !['list', 'read', 'write', 'command', 'finish'].includes(result.action)) throw new Error('Model returned an unsupported action.')
  return result
}

async function execute(task) {
  if (!nimKey) throw new Error('NVIDIA_API_KEY is missing in the runner.')
  const workspace = taskDirectory(task.id)
  await mkdir(workspace, { recursive: true })
  const stateDir = path.join(workspace, '.framecut-agent')
  const eventFile = path.join(stateDir, 'events.ndjson')
  await mkdir(stateDir, { recursive: true })
  const skillContext = (await skills()).map((skill) => `- ${skill.name}: ${(skill.text.replace(/\r/g, '').match(/^description:\s*(.*)$/m)?.[1] ?? '').slice(0, 300)} (read ${path.join(skillsRoot, skill.name, 'SKILL.md')} before using it)`).join('\n')
  const prior = await readFile(eventFile, 'utf8').catch(() => '')
  const messages = [{ role: 'system', content: `${instructions}\n\nAvailable reusable skills:\n${skillContext}` }, { role: 'user', content: `Task: ${task.prompt}\nWorkspace: ${workspace}\nPrior task activity (if any):\n${prior.slice(-12_000)}\nStart by inspecting the workspace.` }]
  const events = []
  const add = async (type, summary, result = '') => { const event = { type, summary, result: String(result).slice(-12_000), at: new Date().toISOString() }; events.push(event); await appendFile(eventFile, `${JSON.stringify(event)}\n`) }
  for (let step = 0; step < maxActions; step += 1) {
    const action = await nextAction(messages)
    let result = ''
    try {
      if (action.action === 'list') {
        const dir = inside(workspace, action.path || '.')
        result = (await readdir(dir, { withFileTypes: true })).slice(0, 300).map((entry) => `${entry.isDirectory() ? 'dir ' : 'file'} ${entry.name}`).join('\n') || '(empty)'
      } else if (action.action === 'read') {
        result = (await readFile(inside(workspace, action.path), 'utf8')).slice(0, 80_000)
      } else if (action.action === 'write') {
        const destination = inside(workspace, action.path)
        await mkdir(path.dirname(destination), { recursive: true })
        await writeFile(destination, String(action.content ?? ''))
        result = `Wrote ${action.path}`
      } else if (action.action === 'command') {
        if (!String(action.command || '').trim()) throw new Error('Command is empty.')
        result = JSON.stringify(await command(workspace, String(action.command).slice(0, 4_000)))
      } else {
        await add('finish', String(action.summary || 'Task completed.'))
        return { workspace: task.id, summary: String(action.summary || 'Task completed.'), events, artifacts: await artifacts(workspace) }
      }
      await add(action.action, String(action.summary || action.action), result)
    } catch (error) { result = `Tool error: ${error.message}`; await add('error', String(action.summary || action.action), result) }
    messages.push({ role: 'assistant', content: JSON.stringify(action) }, { role: 'user', content: `Tool result:\n${result}` })
  }
  return { workspace: task.id, summary: 'The configured action limit was reached.', events, artifacts: await artifacts(workspace) }
}

createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://runner.internal')
  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, model, workspaceRoot: root, workspaceRootReady: existsSync(root), skills: (await skills()).map((skill) => skill.name) })
  if (!token || req.headers['x-agent-runner-token'] !== token) return send(res, 401, { error: 'Runner authentication failed.' })
  const fileMatch = url.pathname.match(/^\/tasks\/([^/]+)\/files\/(.+)$/)
  if (req.method === 'GET' && fileMatch) {
    try {
      const workspace = taskDirectory(decodeURIComponent(fileMatch[1]))
      const relative = decodeURIComponent(fileMatch[2])
      const source = await readFile(inside(workspace, relative))
      return sendFile(res, source, path.basename(relative))
    } catch (error) { return send(res, 404, { error: error.message }) }
  }
  // One tool step for the chat agent: POST /workspaces/:id/exec {tool, args}
  const execMatch = url.pathname.match(/^\/workspaces\/([^/]+)\/exec$/)
  if (req.method === 'POST' && execMatch) {
    try {
      const workspace = taskDirectory(decodeURIComponent(execMatch[1]))
      await mkdir(workspace, { recursive: true })
      const { tool, args = {} } = await body(req, 5_000_000)
      if (tool === 'bash') {
        if (!String(args.command || '').trim()) throw new Error('Command is empty.')
        return send(res, 200, await command(workspace, String(args.command).slice(0, 8_000)))
      }
      if (tool === 'write_file') {
        const destination = inside(workspace, args.path)
        await mkdir(path.dirname(destination), { recursive: true })
        await writeFile(destination, String(args.content ?? ''))
        return send(res, 200, { code: 0, output: `Wrote ${args.path} (${Buffer.byteLength(String(args.content ?? ''))} bytes)` })
      }
      if (tool === 'read_file') return send(res, 200, { code: 0, output: (await readFile(inside(workspace, args.path), 'utf8')).slice(0, 80_000) })
      if (tool === 'list_files') return send(res, 200, { code: 0, files: await artifacts(workspace) })
      return send(res, 400, { error: `Unknown tool ${tool}` })
    } catch (error) { return send(res, 200, { code: 1, output: `Tool error: ${error.message}` }) }
  }
  if (req.method !== 'POST' || url.pathname !== '/tasks') return send(res, 404, { error: 'Not found.' })
  try { const task = await body(req); if (!isRecord(task) || typeof task.id !== 'string' || typeof task.prompt !== 'string' || !task.prompt.trim()) return send(res, 400, { error: 'Task id and prompt are required.' }); return send(res, 200, await execute({ id: task.id, prompt: task.prompt.trim().slice(0, 16_000) })) } catch (error) { return send(res, 500, { error: error.message }) }
}).listen(port, '0.0.0.0', () => console.log(`Agent runner listening on ${port}`))
