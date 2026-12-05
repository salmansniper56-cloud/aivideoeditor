// Thin client for NVIDIA NIM (OpenAI-compatible) chat completions.
// All model calls in the auto-edit pipeline go through here.

const ENDPOINT = process.env.NIM_BASE_URL?.replace(/\/$/, '') || 'https://integrate.api.nvidia.com/v1'

export const models = {
  director: process.env.NIM_DIRECTOR_MODEL || process.env.NVIDIA_MODEL_ID || 'nvidia/nemotron-3-ultra-550b-a55b',
  directorFallback: process.env.NIM_DIRECTOR_FALLBACK_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
  vision: process.env.NIM_VISION_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  audio: process.env.NIM_AUDIO_MODEL || 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
}

export function nimConfigured() {
  return Boolean(process.env.NVIDIA_API_KEY?.trim())
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function readStream(response, signal) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  const consume = (line) => {
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return
    let chunk
    try {
      chunk = JSON.parse(data)
    } catch {
      return
    }
    const delta = chunk.choices?.[0]?.delta?.content
    if (typeof delta === 'string') content += delta
  }
  try {
    while (true) {
      if (signal?.aborted) throw new Error('NIM request was cancelled.')
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) consume(line)
    }
    buffer += decoder.decode()
    if (buffer) consume(buffer)
    return content
  } finally {
    reader.releaseLock()
  }
}

/**
 * Call a NIM chat model and return the assistant text.
 * Retries on 429/5xx and network errors with backoff.
 */
export async function chat({ model, messages, maxTokens = 2048, temperature = 0.2, topP = 0.95, thinking, stream = false, timeoutMs = 180_000, signal, retries = 2 }) {
  const apiKey = process.env.NVIDIA_API_KEY?.trim()
  if (!apiKey) throw new Error('NVIDIA_API_KEY is not configured on the API server.')

  let lastError
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw new Error('Cancelled.')
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort)
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const body = { model, messages, max_tokens: maxTokens, temperature, top_p: topP, stream }
      if (thinking !== undefined) body.chat_template_kwargs = { enable_thinking: thinking }
      const response = await fetch(`${ENDPOINT}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          accept: stream ? 'text/event-stream' : 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).slice(0, 300)
        const error = new Error(`${model} returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`)
        error.status = response.status
        throw error
      }
      if (stream) return await readStream(response, controller.signal)
      const json = await response.json()
      return json.choices?.[0]?.message?.content ?? ''
    } catch (error) {
      lastError = controller.signal.aborted && !signal?.aborted ? new Error(`${model} timed out after ${Math.round(timeoutMs / 1000)}s.`) : error
      const retriable = !error.status || error.status === 429 || error.status >= 500
      if (!retriable || signal?.aborted || attempt === retries) break
      await sleep(1500 * (attempt + 1) ** 2)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
  throw lastError
}

/** Strip <think> blocks and markdown fences, then parse the first JSON object/array. */
export function extractJson(text) {
  let content = String(text ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '')
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) content = fenced[1]
  const firstObject = content.indexOf('{')
  const firstArray = content.indexOf('[')
  const useArray = firstArray >= 0 && (firstObject < 0 || firstArray < firstObject)
  const start = useArray ? firstArray : firstObject
  const end = useArray ? content.lastIndexOf(']') : content.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('Model did not return JSON.')
  const raw = content.slice(start, end + 1)
  try {
    return JSON.parse(raw)
  } catch (error) {
    try {
      return JSON.parse(repairJson(raw))
    } catch {
      throw new Error(`Model returned malformed JSON (${error.message}).`)
    }
  }
}

/** Fix common LLM JSON slips: missing opening quotes on string values, trailing commas, smart quotes. */
function repairJson(text) {
  return text
    .replace(/[“”]/g, '"')
    .replace(/":\s*(?!true\b|false\b|null\b)([A-Za-zÀ-￿][^"\n]*")/g, '": "$1')
    .replace(/,\s*([}\]])/g, '$1')
}

/** Run async tasks with a concurrency limit. */
export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length)
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return results
}
