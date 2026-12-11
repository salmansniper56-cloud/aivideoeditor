import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

// Web search + page reading for the learner.
// Only text pages are read (HTML, Markdown, plain text). Nothing downloaded is ever saved as a file or executed.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 FrameCutLearner/1.0'
const MAX_PAGE_BYTES = 1_500_000
const MAX_TEXT_CHARS = Number(process.env.LEARNING_MAX_PAGE_CHARS || 24_000)

/** Which search backend is available: brave | tavily | duckduckgo (keyless, best effort) | none */
export function searchProvider() {
  const forced = process.env.LEARNING_SEARCH_PROVIDER?.trim().toLowerCase()
  if (forced) return forced
  if (process.env.BRAVE_SEARCH_API_KEY?.trim()) return 'brave'
  if (process.env.TAVILY_API_KEY?.trim()) return 'tavily'
  return 'duckduckgo'
}

/** Returns [{ title, url, snippet }]. */
export async function webSearch(query, { count = 5, signal } = {}) {
  const provider = searchProvider()
  if (provider === 'none') return []
  if (provider === 'brave') {
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`
    const response = await fetch(url, { headers: { accept: 'application/json', 'x-subscription-token': process.env.BRAVE_SEARCH_API_KEY.trim() }, signal })
    if (!response.ok) throw new Error(`Brave search returned HTTP ${response.status}`)
    const json = await response.json()
    return (json.web?.results ?? []).slice(0, count).map((r) => ({ title: r.title, url: r.url, snippet: r.description ?? '' }))
  }
  if (provider === 'tavily') {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ api_key: process.env.TAVILY_API_KEY.trim(), query, max_results: count }),
      signal,
    })
    if (!response.ok) throw new Error(`Tavily search returned HTTP ${response.status}`)
    const json = await response.json()
    return (json.results ?? []).slice(0, count).map((r) => ({ title: r.title, url: r.url, snippet: r.content ?? '' }))
  }
  // Keyless fallback: DuckDuckGo's HTML results page. It can rate-limit; set a Brave or Tavily key for reliability.
  const response = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, { headers: { 'user-agent': UA }, signal })
  if (!response.ok) throw new Error(`DuckDuckGo returned HTTP ${response.status}`)
  const html = await response.text()
  const results = []
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g
  let match
  while ((match = re.exec(html)) && results.length < count) {
    let href = decodeEntities(match[1])
    const wrapped = href.match(/[?&]uddg=([^&]+)/)
    if (wrapped) href = decodeURIComponent(wrapped[1])
    if (href.startsWith('//')) href = `https:${href}`
    if (!/^https?:\/\//.test(href) || /duckduckgo\.com\/y\.js/.test(href)) continue
    results.push({ title: stripTags(match[2]), url: href, snippet: '' })
  }
  return results
}

export function isPublicAddress(address) {
  const family = isIP(address)
  if (family === 4) {
    const [a, b, c, d] = address.split('.').map(Number)
    if ([a, b, c, d].some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && ((b === 0 && (c === 0 || c === 2)) || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113) ||
      (a === 255 && b === 255 && c === 255 && d === 255)
    )
  }
  if (family !== 6) return false
  const normalized = address.toLowerCase()
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7)
    if (isIP(mapped) === 4) return isPublicAddress(mapped)
    const parts = mapped.split(':')
    if (parts.length === 2 && parts.every((part) => /^[\da-f]{1,4}$/.test(part))) {
      const high = Number.parseInt(parts[0], 16)
      const low = Number.parseInt(parts[1], 16)
      return isPublicAddress(`${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`)
    }
    return false
  }
  const first = Number.parseInt(normalized.split(':')[0] || '0', 16)
  return first >= 0x2000 && first <= 0x3fff &&
    !normalized.startsWith('2001:db8:') &&
    !normalized.startsWith('2001:10:') &&
    !normalized.startsWith('2002:')
}

export async function publicHttpUrl(value, resolve = lookup) {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (isIP(host)) return isPublicAddress(host) ? url : null
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null
    const addresses = await resolve(host, { all: true, verbatim: true })
    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) return null
    return url
  } catch {
    return null
  }
}

const BLOCKED_HOSTS = /(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|pinterest\.com)$/i

export async function fetchPage(url, signal, { resolve = lookup, fetchPageImpl = fetch } = {}) {
  let current = url
  const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000)
  for (let redirects = 0; redirects <= 5; redirects++) {
    const safeUrl = await publicHttpUrl(current, resolve)
    if (!safeUrl) return null
    const response = await fetchPageImpl(safeUrl, {
      headers: { 'user-agent': UA, accept: 'text/html,text/plain,text/markdown;q=0.9,*/*;q=0.1' },
      redirect: 'manual',
      signal: requestSignal,
    })
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, url: safeUrl.href }
    const location = response.headers.get('location')
    await response.body?.cancel()
    if (!location || redirects === 5) return null
    current = new URL(location, safeUrl).href
  }
  return null
}

/** Fetch a page and return readable text, or null when it isn't a readable text page. */
export async function readPage(url, { signal, resolve = lookup, fetchPageImpl = fetch } = {}) {
  const initialUrl = await publicHttpUrl(url, resolve)
  if (!initialUrl || BLOCKED_HOSTS.test(initialUrl.hostname)) return null
  const fetched = await fetchPage(initialUrl.href, signal, { resolve, fetchPageImpl })
  if (!fetched) return null
  const { response } = fetched
  if (!response.ok) return null
  const type = response.headers.get('content-type') ?? ''
  if (!/text\/(html|plain|markdown)|application\/xhtml/i.test(type)) {
    await response.body?.cancel()
    return null
  }
  // Read at most MAX_PAGE_BYTES.
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    chunks.push(value)
    if (size > MAX_PAGE_BYTES) {
      await reader.cancel()
      break
    }
  }
  const raw = new TextDecoder().decode(Buffer.concat(chunks))
  const text = /html/i.test(type) ? htmlToText(raw) : raw
  const title = (raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim()
  return { url: fetched.url, title: decodeEntities(stripTags(title)).slice(0, 200), text: text.slice(0, MAX_TEXT_CHARS) }
}

function stripTags(html) {
  return decodeEntities(String(html).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
}

export function htmlToText(html) {
  let body = String(html)
  const main = body.match(/<(article|main)[^>]*>([\s\S]*?)<\/\1>/i)
  if (main && main[2].length > 2000) body = main[2]
  body = body
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe|aside)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/pre)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => `\n${'#'.repeat(Number(n))} `)
  return decodeEntities(body.replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n\n')
    .trim()
}
