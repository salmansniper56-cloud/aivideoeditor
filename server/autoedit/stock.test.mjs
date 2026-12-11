import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { searchPexels } from './stock.mjs'

const originalFetch = globalThis.fetch
const originalApiKey = process.env.PEXELS_API_KEY

afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalApiKey === undefined) delete process.env.PEXELS_API_KEY
  else process.env.PEXELS_API_KEY = originalApiKey
})

test('search uses the server key and returns only safe photo metadata', async () => {
  process.env.PEXELS_API_KEY = 'server-only-test-key'
  let requestUrl
  let authorization
  globalThis.fetch = async (input, init) => {
    requestUrl = new URL(input)
    authorization = new Headers(init.headers).get('authorization')
    return new Response(JSON.stringify({
      photos: [{
        id: 123,
        url: 'https://www.pexels.com/photo/forest-123/',
        photographer: 'Test creator',
        width: 1920,
        height: 1080,
        src: {
          large: 'https://images.pexels.com/photos/123/large.jpg',
          medium: 'https://images.pexels.com/photos/123/medium.jpg',
        },
      }],
    }), { headers: { 'content-type': 'application/json' } })
  }

  const results = await searchPexels('forest at sunrise', 'photo')

  assert.equal(requestUrl.pathname, '/v1/search')
  assert.equal(requestUrl.searchParams.get('query'), 'forest at sunrise')
  assert.equal(authorization, 'server-only-test-key')
  assert.deepEqual(results, [{
    id: '123',
    kind: 'photo',
    title: 'Photo by Test creator',
    creator: 'Test creator',
    sourceUrl: 'https://www.pexels.com/photo/forest-123/',
    previewUrl: 'https://images.pexels.com/photos/123/medium.jpg',
    width: 1920,
    height: 1080,
  }])
  assert.equal(JSON.stringify(results).includes('server-only-test-key'), false)
})

test('search rejects media links outside the Pexels video CDN', async () => {
  process.env.PEXELS_API_KEY = 'server-only-test-key'
  globalThis.fetch = async () => new Response(JSON.stringify({
    videos: [{
      id: 456,
      url: 'https://www.pexels.com/video/456/',
      image: 'https://images.pexels.com/videos/456/preview.jpg',
      user: { name: 'Test creator' },
      video_files: [{ file_type: 'video/mp4', width: 1280, link: 'https://example.com/video-files/456.mp4' }],
    }],
  }), { headers: { 'content-type': 'application/json' } })

  await assert.rejects(searchPexels('city at night', 'video'), /invalid video result/i)
})
