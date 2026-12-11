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
import { ROOT, adminModel, runTurn, undoTurn } from './agent.mjs'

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
const settings = { autoRunCommands: process.env.ADMIN_AUTO_RUN_COMMANDS === 'true' }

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
      return sendJson(res, 200, { model: adminModel(), configured: Boolean(process.env.NVIDIA_API_KEY?.trim()), apiRunning: Boolean(api.child), settings, chats: chats.map(summary).reverse() })
    }
    if (parts[0] === 'settings' && m === 'POST') {
      const body = await readJson(req)
      if (typeof body.autoRunCommands === 'boolean') settings.autoRunCommands = body.autoRunCommands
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

    if (chat && !parts[2] && m === 'GET') return sendJson(res, 200, { chat: { ...chat, running: running.has(chat.id) } })
    if (chat && !parts[2] && m === 'DELETE') {
      running.get(chat.id)?.abort()
      chats = chats.filter((c) => c !== chat)
      saveChats()
      return sendJson(res, 200, { ok: true })
    }
    if (chat && parts[2] === 'stop' && m === 'POST') {
      running.get(chat.id)?.abort()
      return sendJson(res, 200, { ok: true })
    }
    if (chat && parts[2] === 'undo' && parts[3] && m === 'POST') {
      const turn = await undoTurn(chat, parts[3])
      saveChats()
      if (turn.files.some((f) => f.path.startsWith('server/') && !f.path.startsWith('server/admin/'))) await restartApi()
      return sendJson(res, 200, { ok: true, files: turn.files.map((f) => f.path) })
    }

    // POST /api/admin/chats/:id/messages {text} -> live event stream
    if (chat && parts[2] === 'messages' && m === 'POST') {
      if (running.has(chat.id)) return sendJson(res, 409, { error: 'The agent is still working on the last message.' })
      const body = await readJson(req)
      const text = String(body.text ?? '').trim()
      if (!text) return sendJson(res, 400, { error: 'Message is empty.' })
      if (chat.title === 'New chat') chat.title = text.slice(0, 60)
      chat.updatedAt = new Date().toISOString()

      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
      const emit = (event, data) => {
        if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }
      const controller = new AbortController()
      running.set(chat.id, controller)
      const keepAlive = setInterval(() => res.write(': ping\n\n'), 15_000)
      const approve = (command) => {
        if (settings.autoRunCommands) return Promise.resolve(true)
        const id = randomBytes(6).toString('hex')
        emit('approval', { id, command })
        return new Promise((resolve) => {
          approvals.set(id, resolve)
          controller.signal.addEventListener('abort', () => resolve(false))
        })
      }
      try {
        await runTurn({ chat, text, emit, signal: controller.signal, approve, apiLogs, restartApi })
        emit('done', {})
      } catch (error) {
        emit('error', { message: controller.signal.aborted ? 'Stopped.' : error.message })
      } finally {
        clearInterval(keepAlive)
        running.delete(chat.id)
        chat.updatedAt = new Date().toISOString()
        saveChats()
        res.end()
      }
      return
    }
    sendJson(res, 404, { error: 'Admin route not found.' })
  } catch (error) {
    if (!res.headersSent) sendJson(res, error.status ?? 500, { error: error.message })
  }
})
server.requestTimeout = 0

if (process.env.ADMIN_NO_CHILD_API !== 'true') startApi()
server.listen(PORT, '127.0.0.1', () => {
  console.log(`\nFrameCut admin agent on http://127.0.0.1:${PORT}  (open the app at /#/admin)`)
  console.log(`Admin token: ${TOKEN}\n`)
})
const shutdown = () => {
  api.child?.kill()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
