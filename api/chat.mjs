// Vercel function for the SalmanAI chat (the local server uses server/index.mjs instead).
import { handleChat } from '../server/chat.mjs'
import { checkRateLimit, isAllowedOrigin, missingSettings, readBody } from './agent.mjs'

export const config = { maxDuration: 60 }

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...headers })
  response.end(JSON.stringify(value))
}

export default async function chat(request, response) {
  if (request.method !== 'POST') return sendJson(response, 405, { error: 'Method not allowed.' }, { allow: 'POST' })
  const missing = missingSettings().filter((m) => process.env.CHAT_RATE_LIMIT?.trim().toLowerCase() === 'on' || !m.includes('REDIS'))
  if (missing.length) return sendJson(response, 503, { error: `Website AI is not configured. Missing Vercel settings: ${missing.join(', ')}` })
  if (!isAllowedOrigin(request.headers.origin)) return sendJson(response, 403, { error: 'This website is not allowed to use the AI. Add its URL to FRAMECUT_ALLOWED_ORIGINS in Vercel.' })
  // Rate limiting is OFF unless CHAT_RATE_LIMIT=on is set in Vercel (turn it on before going public).
  if (process.env.CHAT_RATE_LIMIT?.trim().toLowerCase() === 'on') try {
    const limited = await checkRateLimit(request)
    if (limited) return sendJson(response, 429, { error: limited.message }, { 'retry-after': String(limited.retryAfter) })
  } catch (error) {
    return sendJson(response, 503, { error: `Rate limiting failed: ${error.message}` })
  }
  await handleChat(request, response, {
    apiKey: process.env.NVIDIA_API_KEY.trim(),
    deadlineMs: 55_000,
    readJson: async () => {
      try { return readBody(request) ?? {} } catch { throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 }) }
    },
  })
}
