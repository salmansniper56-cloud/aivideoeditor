const model = process.env.EDITOR_AGENT_MODEL?.trim() || process.env.NVIDIA_MODEL_ID?.trim() || 'nvidia/nemotron-3-ultra-550b-a55b'
const allowedOrigins = (process.env.FRAMECUT_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean)

export default function status(request, response) {
  response.writeHead(request.method === 'GET' ? 200 : 405, {
    'allow': 'GET',
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })

  if (request.method !== 'GET') {
    response.end(JSON.stringify({ error: 'Method not allowed.' }))
    return
  }

  const configured = Boolean(process.env.NVIDIA_API_KEY?.trim())
  const rateLimitConfigured = Boolean(process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim())
  const agent = configured && rateLimitConfigured && allowedOrigins.length > 0
  response.end(JSON.stringify({
    configured,
    model,
    agent,
    ...(agent ? {} : { error: 'The hosted AI service is not fully configured.' }),
  }))
}
