export default function handler(request, response) {
  response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify({
    hasUrl: !!process.env.UPSTASH_REDIS_REST_URL,
    hasToken: !!process.env.UPSTASH_REDIS_REST_TOKEN,
    urlPrefix: process.env.UPSTASH_REDIS_REST_URL?.slice(0, 50),
    tokenPrefix: process.env.UPSTASH_REDIS_REST_TOKEN?.slice(0, 10),
    nodeEnv: process.env.NODE_ENV,
    vercelEnv: process.env.VERCEL_ENV,
    allEnvKeys: Object.keys(process.env).filter(k => k.includes('UPSTASH') || k.includes('KV') || k.includes('NVIDIA') || k.includes('FRAMECUT')),
  }, null, 2))
}
