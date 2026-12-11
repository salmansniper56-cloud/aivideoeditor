import assert from 'node:assert/strict'
import { test } from 'node:test'
import status from './status.mjs'

function mockResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(code, headers) {
      this.statusCode = code
      this.headers = headers
    },
    end(body) {
      this.body = body
    },
  }
}

test('hosted status reports the agent unavailable until required server config exists', () => {
  const names = ['FRAMECUT_ALLOWED_ORIGINS', 'NVIDIA_API_KEY', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN']
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  for (const name of names) delete process.env[name]
  try {
    const response = mockResponse()
    status({ method: 'GET' }, response)
    const body = JSON.parse(response.body)
    assert.equal(response.statusCode, 200)
    assert.equal(body.configured, false)
    assert.equal(body.agent, false)
    assert.deepEqual(body.missing, [
      'NVIDIA_API_KEY',
      'FRAMECUT_ALLOWED_ORIGINS',
      'UPSTASH_REDIS_REST_URL or KV_REST_API_URL',
      'UPSTASH_REDIS_REST_TOKEN or KV_REST_API_TOKEN',
    ])
    assert.match(body.error, /Missing hosted AI configuration/)
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  }
})

test('hosted status rejects non-GET methods', () => {
  const response = mockResponse()
  status({ method: 'POST' }, response)
  assert.equal(response.statusCode, 405)
  assert.equal(response.headers.allow, 'GET')
})

test('hosted status accepts Vercel Marketplace Upstash variable names', () => {
  const names = [
    'FRAMECUT_ALLOWED_ORIGINS',
    'NVIDIA_API_KEY',
    'UPSTASH_REDIS_REST_URL',
    'UPSTASH_REDIS_REST_TOKEN',
    'KV_REST_API_URL',
    'KV_REST_API_TOKEN',
  ]
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  process.env.FRAMECUT_ALLOWED_ORIGINS = 'https://www.onlinepakistan.live'
  process.env.NVIDIA_API_KEY = 'configured'
  process.env.KV_REST_API_URL = 'https://example.upstash.io'
  process.env.KV_REST_API_TOKEN = 'configured'
  delete process.env.UPSTASH_REDIS_REST_URL
  delete process.env.UPSTASH_REDIS_REST_TOKEN
  try {
    const response = mockResponse()
    status({ method: 'GET' }, response)
    const body = JSON.parse(response.body)
    assert.equal(body.agent, true)
    assert.equal(body.missing, undefined)
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  }
})
