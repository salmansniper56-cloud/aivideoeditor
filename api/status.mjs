const model = process.env.EDITOR_AGENT_MODEL?.trim() || process.env.NVIDIA_MODEL_ID?.trim() || 'nvidia/nemotron-3-ultra-550b-a55b'

function missingSettings() {
  const missing = []
  if (!process.env.NVIDIA_API_KEY?.trim()) missing.push('NVIDIA_API_KEY')
  const allowedOrigins = (process.env.FRAMECUT_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => {
      try {
        const parsed = new URL(origin)
        return parsed.protocol === 'https:' && parsed.origin === origin
      } catch {
        return false
      }
    })
  if (!allowedOrigins.length) missing.push('FRAMECUT_ALLOWED_ORIGINS')
  if (!process.env.UPSTASH_REDIS_REST_URL?.trim() && !process.env.KV_REST_API_URL?.trim()) missing.push('UPSTASH_REDIS_REST_URL or KV_REST_API_URL')
  if (!process.env.UPSTASH_REDIS_REST_TOKEN?.trim() && !process.env.KV_REST_API_TOKEN?.trim()) missing.push('UPSTASH_REDIS_REST_TOKEN or KV_REST_API_TOKEN')
  return missing
}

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

  const missing = missingSettings()
  const configured = !missing.includes('NVIDIA_API_KEY')
  const agent = missing.length === 0
  response.end(JSON.stringify({
    configured,
    model,
    agent,
    ...(agent ? {} : {
      error: `Missing hosted AI configuration: ${missing.join(', ')}.`,
      missing,
    }),
  }))
}
