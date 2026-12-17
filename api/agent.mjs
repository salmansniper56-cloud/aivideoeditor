import { createHash } from 'node:crypto'
import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'
import { agentSystemPrompt, readAgentReply } from '../server/editor-agent-core.mjs'

export const config = { maxDuration: 60 }

const model = () => process.env.EDITOR_AGENT_MODEL?.trim() || process.env.NVIDIA_MODEL_ID?.trim() || 'nvidia/nemotron-3-ultra-550b-a55b'
const endpoint = () => `${process.env.NIM_BASE_URL?.replace(/\/$/, '') || 'https://integrate.api.nvidia.com/v1'}/chat/completions`
let rateLimiters

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    ...headers,
  })
  response.end(JSON.stringify(value))
}

function allowedOrigins() {
  return (process.env.FRAMECUT_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
}

export function missingSettings() {
  const missing = []
  if (!process.env.NVIDIA_API_KEY?.trim()) missing.push('NVIDIA_API_KEY')
  if (!allowedOrigins().some((allowed) => {
    try {
      const parsed = new URL(allowed)
      return parsed.protocol === 'https:' && parsed.origin === allowed
    } catch {
      return false
    }
  })) missing.push('FRAMECUT_ALLOWED_ORIGINS')
  if (!process.env.UPSTASH_REDIS_REST_URL?.trim() && !process.env.KV_REST_API_URL?.trim()) missing.push('UPSTASH_REDIS_REST_URL or KV_REST_API_URL')
  if (!process.env.UPSTASH_REDIS_REST_TOKEN?.trim() && !process.env.KV_REST_API_TOKEN?.trim()) missing.push('UPSTASH_REDIS_REST_TOKEN or KV_REST_API_TOKEN')
  return missing
}

export function isAllowedOrigin(value) {
  if (typeof value !== 'string') return false
  try {
    const origin = new URL(value).origin
    return allowedOrigins().some((allowed) => {
      try {
        return new URL(allowed).origin === allowed && origin === allowed
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

function getRateLimiters() {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim() || process.env.KV_REST_API_URL?.trim()
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || process.env.KV_REST_API_TOKEN?.trim()
  if (!url || !token) throw new Error('Public AI rate limiting is not configured.')
  if (!rateLimiters) {
    const redis = new Redis({ url, token })
    rateLimiters = {
      hourly: new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(10, '1 h'),
        prefix: 'framecut:agent:ip:hour',
      }),
      daily: new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(50, '24 h'),
        prefix: 'framecut:agent:ip:day',
      }),
      siteDaily: new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(500, '24 h'),
        prefix: 'framecut:agent:site:day',
      }),
    }
  }
  return rateLimiters
}

export async function checkRateLimit(request) {
  const forwarded = request.headers['x-forwarded-for']
  const ip = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim()
  if (!ip) throw new Error('Client IP is unavailable for rate limiting.')
  const clientId = createHash('sha256').update(ip).digest('hex')
  const limits = getRateLimiters()

  for (const [limiter, identifier] of [
    [limits.hourly, clientId],
    [limits.daily, clientId],
    [limits.siteDaily, 'all-visitors'],
  ]) {
    const result = await limiter.limit(identifier)
    if (!result.success) {
      return {
        retryAfter: Math.max(1, Math.ceil((result.reset - Date.now()) / 1000)),
        message: identifier === 'all-visitors'
          ? 'The website AI has reached its daily usage limit. Please try again tomorrow.'
          : 'You have reached the AI chat usage limit. Please try again later.',
      }
    }
  }
  return null
}

export function readBody(request) {
  const raw = request.body
  if (typeof raw === 'string') return JSON.parse(raw)
  if (Buffer.isBuffer(raw)) return JSON.parse(raw.toString('utf8'))
  return raw
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function buildMessages(body) {
  const history = (Array.isArray(body.history) ? body.history : [])
    .filter((message) => isRecord(message) && ['user', 'assistant'].includes(message.role) && typeof message.text === 'string' && message.text.trim())
    .slice(-12)
    .map((message) => ({ role: message.role, content: message.text.slice(0, 2000) }))
  const messages = [{ role: 'system', content: agentSystemPrompt() }]

  for (const message of history) {
    const last = messages[messages.length - 1]
    if (last.role === message.role) last.content += `\n\n${message.content}`
    else messages.push(message)
  }

  const context = isRecord(body.context) ? body.context : {}
  const userContent = JSON.stringify({ message: body.prompt.trim(), editorContext: context }).slice(0, 24_000)
  if (messages[messages.length - 1].role === 'user') messages.push({ role: 'assistant', content: '(continuing)' })
  messages.push({ role: 'user', content: userContent })
  return messages
}

async function askNvidia(messages, signal) {
  const response = await fetch(endpoint(), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.NVIDIA_API_KEY.trim()}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      model: model(),
      messages,
      temperature: 0.5,
      top_p: 0.95,
      max_tokens: 2500,
      chat_template_kwargs: { enable_thinking: false },
      stream: false,
    }),
    signal,
  })
  if (!response.ok) throw Object.assign(new Error(`NVIDIA NIM returned HTTP ${response.status}.`), { upstream: true })
  const data = await response.json()
  return String(data.choices?.[0]?.message?.content ?? '')
}

export default async function agent(request, response) {
  if (request.method !== 'POST') {
    sendJson(response, 405, { error: 'Method not allowed.' }, { allow: 'POST' })
    return
  }
  if (!isAllowedOrigin(request.headers.origin)) {
    sendJson(response, 403, { error: 'This origin is not allowed to use the FrameCut AI service.' })
    return
  }
  const missing = missingSettings()
  if (missing.length) {
    sendJson(response, 503, { error: `Missing hosted AI configuration: ${missing.join(', ')}.`, missing })
    return
  }

  let body
  try {
    body = readBody(request)
  } catch {
    sendJson(response, 400, { error: 'Request body must be valid JSON.' })
    return
  }
  if (!isRecord(body) || typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 4000) {
    sendJson(response, 400, { error: 'Message must be between 1 and 4000 characters.' })
    return
  }
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 65_536) {
    sendJson(response, 413, { error: 'Request is too large.' })
    return
  }

  try {
    const limited = await checkRateLimit(request)
    if (limited) {
      sendJson(response, 429, { error: limited.message }, { 'retry-after': String(limited.retryAfter) })
      return
    }
  } catch {
    sendJson(response, 503, { error: 'The hosted AI rate limiter is unavailable; no AI request was sent.' })
    return
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 55_000)
  response.on('close', () => {
    if (!response.writableEnded) controller.abort()
  })

  try {
    const messages = buildMessages(body)
    let content = await askNvidia(messages, controller.signal)
    let answer
    try {
      answer = readAgentReply(content)
    } catch (error) {
      content = await askNvidia([
        ...messages,
        { role: 'assistant', content },
        { role: 'user', content: `That answer could not be used: ${error.message} Return ONLY the corrected JSON in the required shape.` },
      ], controller.signal)
      answer = readAgentReply(content)
    }
    sendJson(response, 200, { ...answer, model: model() })
  } catch (error) {
    if (response.destroyed) return
    const timedOut = controller.signal.aborted
    sendJson(response, timedOut ? 504 : 502, {
      error: timedOut
        ? 'The FrameCut agent took too long. Try again.'
        : error.upstream
          ? `${error.message} Check the server-side model and API key configuration.`
          : `The FrameCut agent failed: ${error.message}`,
    })
  } finally {
    clearTimeout(timer)
  }
}
