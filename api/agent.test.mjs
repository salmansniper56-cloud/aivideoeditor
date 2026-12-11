import assert from 'node:assert/strict'
import { test } from 'node:test'
import agent from './agent.mjs'

function mockResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writableEnded: false,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
    },
    end(body) {
      this.body = body
      this.writableEnded = true
    },
    on() {},
  }
}

test('hosted agent rejects origins outside the configured website', async () => {
  const previous = process.env.FRAMECUT_ALLOWED_ORIGINS
  process.env.FRAMECUT_ALLOWED_ORIGINS = 'https://www.onlinepakistan.live'
  try {
    const response = mockResponse()
    await agent({ method: 'POST', headers: { origin: 'https://attacker.example' }, body: { prompt: 'hi' } }, response)
    assert.equal(response.statusCode, 403)
  } finally {
    if (previous === undefined) delete process.env.FRAMECUT_ALLOWED_ORIGINS
    else process.env.FRAMECUT_ALLOWED_ORIGINS = previous
  }
})

test('hosted agent fails closed when server secrets and rate limiter are missing', async () => {
  const names = ['FRAMECUT_ALLOWED_ORIGINS', 'NVIDIA_API_KEY', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN']
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  process.env.FRAMECUT_ALLOWED_ORIGINS = 'https://www.onlinepakistan.live'
  delete process.env.NVIDIA_API_KEY
  delete process.env.UPSTASH_REDIS_REST_URL
  delete process.env.UPSTASH_REDIS_REST_TOKEN
  delete process.env.KV_REST_API_URL
  delete process.env.KV_REST_API_TOKEN
  try {
    const response = mockResponse()
    await agent({ method: 'POST', headers: { origin: 'https://www.onlinepakistan.live' }, body: { prompt: 'hi' } }, response)
    assert.equal(response.statusCode, 503)
    const body = JSON.parse(response.body)
    assert.deepEqual(body.missing, [
      'NVIDIA_API_KEY',
      'UPSTASH_REDIS_REST_URL or KV_REST_API_URL',
      'UPSTASH_REDIS_REST_TOKEN or KV_REST_API_TOKEN',
    ])
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  }
})
