import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isPublicAddress, readPage } from './web.mjs'

test('public-address guard rejects private, loopback, link-local, and mapped private addresses', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '172.20.1.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fc00::1', 'fe80::1', '::ffff:192.168.1.1']) {
    assert.equal(isPublicAddress(address), false, `${address} should not be fetched`)
  }
  assert.equal(isPublicAddress('8.8.8.8'), true)
  assert.equal(isPublicAddress('2001:4860:4860::8888'), true)
})

test('page reader validates every redirect before fetching its destination', async () => {
  let fetchCount = 0
  const result = await readPage('https://research.example/article', {
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchPageImpl: async () => {
      fetchCount++
      return {
        status: 302,
        headers: new Headers({ location: 'http://127.0.0.1/admin' }),
        body: null,
      }
    },
  })

  assert.equal(result, null)
  assert.equal(fetchCount, 1)
})
