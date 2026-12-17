// SalmanAI chat: streaming, Claude-style assistant on NVIDIA Nemotron with web tools.
import { readPage, webSearch } from './learning/web.mjs'

const BASE = process.env.NIM_BASE_URL?.replace(/\/$/, '') || 'https://integrate.api.nvidia.com/v1'
const MODELS = {
  ultra: process.env.NVIDIA_MODEL_ID || 'nvidia/nemotron-3-ultra-550b-a55b',
  fast: process.env.NIM_DIRECTOR_FALLBACK_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
  vision: process.env.NIM_VISION_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
}
const MAX_STEPS = 8

const TOOLS = [
  { type: 'function', function: { name: 'web_search', description: 'Search the web for current information. Use for news, prices, recent facts, or anything you are unsure of.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } },
  { type: 'function', function: { name: 'read_url', description: 'Fetch a public web page and return its readable text.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } } },
]

function systemPrompt() {
  const now = new Date().toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Karachi' })
  return `You are SalmanAI, a helpful, thoughtful AI assistant built on NVIDIA Nemotron. Current date: ${now}.
- Answer in the user's language (including Roman Urdu if they write that way).
- Be direct and well organized. Use Markdown: headings, lists, tables and fenced code blocks with a language tag.
- Use the web_search and read_url tools for anything current or that you are unsure of, and cite the URLs you used.
- When the user asks for a web page, app, game, UI, chart or interactive demo, write ONE complete self-contained HTML file in a single \`\`\`html code block (inline CSS/JS; CDN libraries allowed). It is shown to the user as a live preview.
- For SVG graphics use a \`\`\`svg block. Never claim to have done something you did not do.`
}

const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

async function runTool(name, args, signal) {
  try {
    if (name === 'web_search') {
      const results = await webSearch(String(args.query ?? ''), { count: 6, signal })
      return { summary: `${results.length} results`, content: JSON.stringify(results), sources: results.map((r) => ({ title: r.title, url: r.url })) }
    }
    if (name === 'read_url') {
      const page = await readPage(String(args.url ?? ''), { signal })
      if (!page) return { summary: 'could not read page', content: 'The page could not be read (blocked, not HTML, or not public).' }
      return { summary: page.title || page.url, content: `${page.title}\n${page.url}\n\n${page.text}`, sources: [{ title: page.title || page.url, url: page.url }] }
    }
    return { summary: 'unknown tool', content: `Unknown tool ${name}` }
  } catch (error) {
    return { summary: 'failed', content: `Tool failed: ${error.message}` }
  }
}

function toApiMessages(messages) {
  return messages.slice(-40).map((m) => {
    if (m.role !== 'user' || !m.images?.length) return { role: m.role, content: String(m.content ?? '') }
    return { role: 'user', content: [{ type: 'text', text: String(m.content ?? '') }, ...m.images.slice(0, 4).map((url) => ({ type: 'image_url', image_url: { url } }))] }
  })
}

/** Streams one completion; returns { text, toolCalls }. */
async function streamStep(res, body, apiKey, signal) {
  const upstream = await fetch(`${BASE}/chat/completions`, { method: 'POST', signal, headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify({ ...body, stream: true }) })
  if (!upstream.ok) {
    const detail = (await upstream.text().catch(() => '')).slice(0, 300)
    throw Object.assign(new Error(`NVIDIA returned HTTP ${upstream.status}. ${detail}`), { status: upstream.status })
  }
  const reader = upstream.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  const calls = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) continue
      const payload = trimmed.slice(5).trim()
      if (payload === '[DONE]') continue
      let json
      try { json = JSON.parse(payload) } catch { continue }
      const delta = json.choices?.[0]?.delta ?? {}
      const reasoning = delta.reasoning_content ?? delta.reasoning
      if (reasoning) send(res, 'thinking', { text: reasoning })
      if (delta.content) { text += delta.content; send(res, 'text', { text: delta.content }) }
      for (const tc of delta.tool_calls ?? []) {
        const slot = (calls[tc.index ?? 0] ??= { id: '', name: '', args: '' })
        if (tc.id) slot.id = tc.id
        if (tc.function?.name) slot.name += tc.function.name
        if (tc.function?.arguments) slot.args += tc.function.arguments
      }
    }
  }
  return { text, toolCalls: calls.filter((c) => c?.name) }
}

export async function handleChat(request, response, { apiKey, readJson }) {
  let body
  try { body = await readJson(request, 25_000_000) } catch (error) {
    response.writeHead(error.status ?? 400, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: error.message })); return
  }
  if (!apiKey) { response.writeHead(503, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: 'NVIDIA_API_KEY is not set in .env' })); return }
  const messages = Array.isArray(body.messages) ? body.messages.filter((m) => ['user', 'assistant'].includes(m?.role)) : []
  if (!messages.length) { response.writeHead(400, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: 'No messages.' })); return }

  response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
  const controller = new AbortController()
  response.on('close', () => controller.abort())

  const hasImages = messages.some((m) => m.images?.length)
  const model = hasImages ? MODELS.vision : MODELS[body.model] ?? MODELS.ultra
  const useTools = !hasImages && body.tools !== false
  const convo = [{ role: 'system', content: systemPrompt() }, ...toApiMessages(messages)]
  send(response, 'meta', { model })

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const req = { model, messages: convo, temperature: 0.6, top_p: 0.95, max_tokens: 8192, chat_template_kwargs: { enable_thinking: Boolean(body.thinking) } }
      let result
      try {
        result = await streamStep(response, useTools ? { ...req, tools: TOOLS, tool_choice: 'auto' } : req, apiKey, controller.signal)
      } catch (error) {
        // Some models/endpoints reject tool definitions: retry once without tools.
        if (useTools && error.status === 400) result = await streamStep(response, req, apiKey, controller.signal)
        else throw error
      }
      if (!result.toolCalls.length) break
      convo.push({ role: 'assistant', content: result.text || '', tool_calls: result.toolCalls.map((c, i) => ({ id: c.id || `call_${step}_${i}`, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })) })
      for (const [i, call] of result.toolCalls.entries()) {
        let args = {}
        try { args = JSON.parse(call.args || '{}') } catch {}
        const id = call.id || `call_${step}_${i}`
        send(response, 'tool', { id, name: call.name, input: args, status: 'running' })
        const out = await runTool(call.name, args, controller.signal)
        send(response, 'tool', { id, name: call.name, input: args, status: 'done', summary: out.summary, sources: out.sources ?? [] })
        convo.push({ role: 'tool', tool_call_id: id, content: out.content.slice(0, 24_000) })
      }
    }
    send(response, 'done', {})
  } catch (error) {
    if (!controller.signal.aborted) send(response, 'error', { error: error.message })
  }
  response.end()
}
