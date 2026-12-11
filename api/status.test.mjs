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
  const names = ['FRAMECUT_ALLOWED_ORIGINS', 'NVIDIA_API_KEY', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']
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
      'UPSTASH_REDIS_REST_URL',
      'UPSTASH_REDIS_REST_TOKEN',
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
