// FrameCut admin server: `npm run admin`
// - starts the normal FrameCut API server (server/index.mjs) as a child process and restarts it when the
//   admin agent changes server code,
// - serves the Admin chat page's API on http://127.0.0.1:3002 (proxied by Vite at /api/admin).
// Access needs the admin token printed in this terminal (stored in .framecut-learning/admin-token.txt).
import { spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { LEARNING_DIR } from '../learning/store.mjs'
import { ROOT, SPEEDS, quickAnswer, runTurn, speedModel, undoTurn } from './agent.mjs'

const PORT = Number(process.env.ADMIN_PORT || 3002)
const CHATS_FILE = path.join(LEARNING_DIR, 'admin-chats.json')
const TOKEN_FILE = path.join(LEARNING_DIR, 'admin-token.txt')

mkdirSync(LEARNING_DIR, { recursive: true })
const TOKEN = process.env.ADMIN_TOKEN?.trim() || (existsSync(TOKEN_FILE) ? readFileSync(TOKEN_FILE, 'utf8').trim() : (() => {
  const t = randomBytes(18).toString('base64url')
  writeFileSync(TOKEN_FILE, t)
  return t
})())

// ------------------------------------------------------------------ child API server

const api = { child: null, logs: [], restarting: null }
function pushLog(text) {
  for (const line of String(text).split(/\r?\n/)) if (line.trim()) api.logs.push(line)
  if (api.logs.length > 400) api.logs.splice(0, api.logs.length - 400)
}
function startApi() {
  const args = existsSync(path.join(ROOT, '.env')) ? ['--env-file=.env', 'server/index.mjs'] : ['server/index.mjs']
  const child = spawn(process.execPath, args, { cwd: ROOT, env: process.env, windowsHide: true })
  child.stdout.on('data', (d) => {
    process.stdout.write(`[api] ${d}`)
    pushLog(d)
  })
  child.stderr.on('data', (d) => {
    process.stderr.write(`[api] ${d}`)
    pushLog(d)
  })
  child.on('exit', (code) => {
    pushLog(`[api exited with code ${code}]`)
    if (api.child === child) api.child = null
  })
  api.child = child
}
async function restartApi() {
  const old = api.child
  if (old) {
    await new Promise((resolve) => {
      old.once('exit', resolve)
      old.kill()
      setTimeout(resolve, 5000)
    })
  }
  pushLog('[restarting API server]')
  startApi()
  await new Promise((resolve) => setTimeout(resolve, 1200))
}
const apiLogs = () => api.logs.slice(-80).join('\n')

// ------------------------------------------------------------------ chats

let chats = []
try {
  chats = existsSync(CHATS_FILE) ? JSON.parse(readFileSync(CHATS_FILE, 'utf8')) : []
} catch {
  chats = []
}
const saveChats = () => writeFileSync(CHATS_FILE, JSON.stringify(chats.slice(-50)))
const running = new Map() // chatId -> AbortController
const approvals = new Map() // approvalId -> resolve
const settings = { autoRunCommands: process.env.ADMIN_AUTO_RUN_COMMANDS === 'true', speed: SPEEDS[process.env.ADMIN_SPEED] ? process.env.ADMIN_SPEED : 'balanced' }

/** Stream a running turn's events to one browser connection (several can watch the same turn). */
function attachListener(res, live) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
  live.listeners.add(res)
  const keepAlive = setInterval(() => !res.writableEnded && res.write(': ping\n\n'), 15_000)
  const detach = () => {
    clearInterval(keepAlive)
    live.listeners.delete(res)
  }
  res.on('close', detach)
  res.on('error', detach)
}

const summary = (c) => ({ id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, running: running.has(c.id) })

// ------------------------------------------------------------------ HTTP

function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}
async function readJson(req) {
  const chunks = []
  let n = 0
  for await (const c of req) {
    n += c.length
    if (n > 1_000_000) throw Object.assign(new Error('Request too large.'), { status: 413 })
    chunks.push(c)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw Object.assign(new Error('Invalid JSON.'), { status: 400 })
  }
}
function isLocalOrigin(value) {
  if (value === undefined) return true
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname)
  } catch {
    return false
  }
}
function tokenOk(given) {
  const a = Buffer.from(String(given ?? ''))
  const b = Buffer.from(TOKEN)
  return a.length === b.length && timingSafeEqual(a, b)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const parts = url.pathname.split('/').filter(Boolean).slice(2) // after api/admin
  if (!url.pathname.startsWith('/api/admin')) return sendJson(res, 404, { error: 'Not found.' })
  if (!isLocalOrigin(req.headers.origin)) return sendJson(res, 403, { error: 'The admin page only works from this computer.' })
  if (!tokenOk(req.headers['x-admin-token'])) return sendJson(res, 401, { error: 'Admin token required.' })

  try {
    const m = req.method
    if (parts[0] === 'status' && m === 'GET') {
      return sendJson(res, 200, { model: speedModel(settings.speed), speeds: Object.fromEntries(Object.entries(SPEEDS).map(([k, v]) => [k, `${v.label} · ${v.model().split('/').pop()}`])), configured: Boolean(process.env.NVIDIA_API_KEY?.trim()), apiRunning: Boolean(api.child), settings, chats: chats.map(summary).reverse() })
    }
    if (parts[0] === 'settings' && m === 'POST') {
      const body = await readJson(req)
      if (typeof body.autoRunCommands === 'boolean') settings.autoRunCommands = body.autoRunCommands
      if (typeof body.speed === 'string' && SPEEDS[body.speed]) settings.speed = body.speed
      return sendJson(res, 200, { settings })
    }
    if (parts[0] === 'approve' && m === 'POST') {
      const body = await readJson(req)
      const resolve = approvals.get(String(body.id))
      if (!resolve) return sendJson(res, 404, { error: 'That request is no longer waiting.' })
      approvals.delete(String(body.id))
      resolve(Boolean(body.allow))
      return sendJson(res, 200, { ok: true })
    }
    if (parts[0] === 'restart-api' && m === 'POST') {
      await restartApi()
      return sendJson(res, 200, { ok: true })
    }
    if (parts[0] === 'chats' && !parts[1] && m === 'POST') {
      const chat = { id: `c${Date.now().toString(36)}`, title: 'New chat', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [], turns: [] }
      chats.push(chat)
      saveChats()
      return sendJson(res, 200, { chat })
    }
    const chat = parts[0] === 'chats' && parts[1] ? chats.find((c) => c.id === parts[1]) : null
    if (parts[0] === 'chats' && parts[1] && !chat) return sendJson(res, 404, { error: 'Chat not found.' })

    if (chat && !parts[2] && m === 'GET') return sendJson(res, 200, { chat: { ...chat, running: running.has(chat.id), runningText: running.get(chat.id)?.text } })
    if (chat && !parts[2] && m === 'DELETE') {
      running.get(chat.id)?.controller.abort()
      chats = chats.filter((c) => c !== chat)
      saveChats()
      return sendJson(res, 200, { ok: true })
    }
    if (chat && parts[2] === 'stop' && m === 'POST') {
      running.get(chat.id)?.controller.abort()
      return sendJson(res, 200, { ok: true })
    }
    if (chat && parts[2] === 'undo' && parts[3] && m === 'POST') {
      const turn = await undoTurn(chat, parts[3])
      saveChats()
      if (turn.files.some((f) => f.path.startsWith('server/') && !f.path.startsWith('server/admin/'))) await restartApi()
      return sendJson(res, 200, { ok: true, files: turn.files.map((f) => f.path) })
    }

    // GET /api/admin/chats/:id/stream -> reconnect to a turn that is still running (replays it so far)
    if (chat && parts[2] === 'stream' && m === 'GET') {
      const live = running.get(chat.id)
      if (!live) return sendJson(res, 200, { running: false })
      attachListener(res, live)
      for (const chunk of live.events) res.write(chunk)
      return
    }
    // POST /api/admin/chats/:id/ask {text}: message the agent while it is working.
    // A fast model answers right away from the progress log, and the agent also reads it on its next step.
    if (chat && parts[2] === 'ask' && m === 'POST') {
      const live = running.get(chat.id)
      if (!live) return sendJson(res, 409, { error: 'The agent has finished; send a normal message.' })
      const body = await readJson(req)
      const question = String(body.text ?? '').trim().slice(0, 4000)
      if (!question) return sendJson(res, 400, { error: 'Message is empty.' })
      live.inbox.push(question)
      live.emit('side_question', { text: question })
      sendJson(res, 202, { ok: true })
      quickAnswer({ question, task: live.text, progress: live.progress.slice(-40), recentText: live.recentText, signal: AbortSignal.timeout(60_000) })
        .then((answer) => {
          live.emit('side_answer', { text: answer || 'Still working — the agent will reply to this on its next step.' })
          chat.messages.push({ role: 'assistant', side: true, content: answer, at: new Date().toISOString() })
        })
        .catch((error) => live.emit('side_answer', { text: `(Quick answer unavailable: ${error.message}. The agent will still see your message.)` }))
      return
    }
    // POST /api/admin/chats/:id/messages {text} -> live event stream
    if (chat && parts[2] === 'messages' && m === 'POST') {
      if (running.has(chat.id)) return sendJson(res, 409, { error: 'The agent is still working on the last message.' })
      const body = await readJson(req)
      const text = String(body.text ?? '').trim()
      if (!text) return sendJson(res, 400, { error: 'Message is empty.' })
      if (chat.title === 'New chat') chat.title = text.slice(0, 60)
      chat.updatedAt = new Date().toISOString()

      let live
      // The turn keeps running even if the page reloads (Vite reloads it when the agent edits frontend files).
      // Every event is kept so a reloaded page can reconnect with GET /chats/:id/stream and replay it.
      const controller = new AbortController()
      live = { controller, text, events: [], listeners: new Set(), inbox: [], progress: [], recentText: '' }
      running.set(chat.id, live)
      live.emit = (event, data) => emit(event, data)
      const emit = (event, data) => {
        // Keep a short progress log for quick status answers.
        if (event === 'tool_end') live.progress.push(data.summary)
        if (event === 'assistant_start') live.recentText = ''
        if (event === 'delta') live.recentText = (live.recentText + data.text).slice(-1500)
        const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
        live.events.push(chunk)
        if (live.events.length > 20_000) live.events.splice(0, 5_000)
        for (const listener of live.listeners) if (!listener.writableEnded) listener.write(chunk)
      }
      attachListener(res, live)
      const approve = (command) => {
        if (settings.autoRunCommands) return Promise.resolve(true)
        const id = randomBytes(6).toString('hex')
        emit('approval', { id, command })
        return new Promise((resolve) => {
          approvals.set(id, (allow) => {
            emit('approval_answered', { id, allow })
            resolve(allow)
          })
          controller.signal.addEventListener('abort', () => resolve(false))
        })
      }
      try {
        await runTurn({ chat, text, emit, signal: controller.signal, approve, apiLogs, restartApi, speed: settings.speed, inbox: live.inbox })
        emit('done', {})
      } catch (error) {
        emit('error', { message: controller.signal.aborted ? 'Stopped.' : error.message })
      } finally {
        running.delete(chat.id)
        chat.updatedAt = new Date().toISOString()
        saveChats()
        for (const listener of live.listeners) listener.end()
      }
      return
    }
    sendJson(res, 404, { error: 'Admin route not found.' })
  } catch (error) {
    if (!res.headersSent) sendJson(res, error.status ?? 500, { error: error.message })
  }
})
server.requestTimeout = 0

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use: the admin agent is probably already running in another window.`)
    console.error('Use that one (open http://localhost:5173/#/admin; the token is in .framecut-learning/admin-token.txt),')
    console.error(`or stop it first:  netstat -ano | findstr :${PORT}   then   taskkill /PID <number> /F\n`)
  } else console.error(error)
  process.exit(1)
})
server.listen(PORT, '127.0.0.1', () => {
  // Start the API server only once the admin port is ours, so a failed start never leaves a stray API process.
  if (process.env.ADMIN_NO_CHILD_API !== 'true') startApi()
  console.log(`\nFrameCut admin agent on http://127.0.0.1:${PORT}  (open the app at http://localhost:5173/#/admin)`)
  console.log(`Admin token: ${TOKEN}\n`)
})
const shutdown = () => {
  api.child?.kill()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
