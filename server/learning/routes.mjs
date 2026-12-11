// HTTP routes for /api/learning/*  (local FrameCut app only, like the rest of the API).
import { cancelLearning, learningStatus, runLearningCycle, verifyLookFilter } from './learner.mjs'
import { applyProposal, rejectProposal, rollbackProposal } from './proposals.mjs'
import { loadKnowledge, saveKnowledge } from './store.mjs'
import { nimConfigured } from '../autoedit/nim.mjs'

function sendJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(value))
}

async function readJson(request) {
  const chunks = []
  let length = 0
  for await (const chunk of request) {
    length += chunk.length
    if (length > 65_536) throw Object.assign(new Error('Request is too large.'), { status: 413 })
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 })
  }
}

export async function handleLearning(request, response, url, { isAllowedOrigin }) {
  if (!url.pathname.startsWith('/api/learning')) return false
  const parts = url.pathname.split('/').filter(Boolean).slice(2)
  const method = request.method
  // Every learning route (reads included) is restricted to the local app: proposals contain source code.
  if (request.headers.origin !== undefined && !isAllowedOrigin(request.headers.origin)) {
    sendJson(response, 403, { error: 'AI Learning is only available to the local FrameCut app.' })
    return true
  }
  if (method !== 'GET' && !isAllowedOrigin(request.headers.origin)) {
    sendJson(response, 403, { error: 'AI Learning is only available to the local FrameCut app.' })
    return true
  }

  try {
    const k = loadKnowledge()
    // GET /api/learning
    if (!parts.length && method === 'GET') {
      sendJson(response, 200, { status: learningStatus(), techniques: k.techniques, looks: k.looks, proposals: k.proposals, runs: k.runs.slice(-10).reverse() })
      return true
    }
    // POST /api/learning/run {topic?}
    if (parts[0] === 'run' && method === 'POST') {
      const body = await readJson(request)
      const topic = typeof body.topic === 'string' && body.topic.trim() ? body.topic.trim().slice(0, 160) : undefined
      if (!nimConfigured()) return sendJson(response, 503, { error: 'NVIDIA_API_KEY is not configured, so FrameCut cannot learn yet.' }), true
      if (learningStatus().running) return sendJson(response, 409, { error: 'A learning run is already in progress.' }), true
      runLearningCycle({ topic }).catch(() => {}) // runs in the background; poll GET /api/learning
      await new Promise((resolve) => setTimeout(resolve, 50))
      sendJson(response, 202, { status: learningStatus() })
      return true
    }
    if (parts[0] === 'cancel' && method === 'POST') {
      cancelLearning()
      sendJson(response, 200, { status: learningStatus() })
      return true
    }
    // POST /api/learning/topics {topic}  /  DELETE /api/learning/topics {topic}
    if (parts[0] === 'topics' && (method === 'POST' || method === 'DELETE')) {
      const body = await readJson(request)
      const topic = String(body.topic ?? '').trim().slice(0, 160)
      if (!topic) return sendJson(response, 400, { error: 'Topic is required.' }), true
      const list = new Set(k.customTopics ?? [])
      if (method === 'POST') list.add(topic)
      else list.delete(topic)
      k.customTopics = [...list].slice(0, 50)
      saveKnowledge()
      sendJson(response, 200, { status: learningStatus() })
      return true
    }
    // PATCH /api/learning/techniques/:id {enabled?, rule?}   DELETE /api/learning/techniques/:id
    if (parts[0] === 'techniques' && parts[1]) {
      const index = k.techniques.findIndex((t) => t.id === parts[1])
      if (index < 0) return sendJson(response, 404, { error: 'Technique not found.' }), true
      if (method === 'DELETE') {
        k.techniques.splice(index, 1)
      } else if (method === 'PATCH') {
        const body = await readJson(request)
        if (typeof body.enabled === 'boolean') k.techniques[index].enabled = body.enabled
        if (typeof body.rule === 'string' && body.rule.trim()) k.techniques[index].rule = body.rule.trim().slice(0, 400)
      } else return false
      saveKnowledge()
      sendJson(response, 200, { ok: true })
      return true
    }
    // PATCH /api/learning/looks/:id {enabled}   DELETE /api/learning/looks/:id
    if (parts[0] === 'looks' && parts[1]) {
      const index = k.looks.findIndex((l) => l.id === parts[1])
      if (index < 0) return sendJson(response, 404, { error: 'Look not found.' }), true
      if (method === 'DELETE') k.looks.splice(index, 1)
      else if (method === 'PATCH') {
        const body = await readJson(request)
        if (typeof body.enabled === 'boolean') k.looks[index].enabled = body.enabled
        if (typeof body.filter === 'string') {
          const problem = await verifyLookFilter(body.filter.trim())
          if (problem) return sendJson(response, 422, { error: problem }), true
          k.looks[index].filter = body.filter.trim()
        }
      } else return false
      saveKnowledge()
      sendJson(response, 200, { ok: true })
      return true
    }
    // POST /api/learning/proposals/:id/(apply|reject|rollback)
    if (parts[0] === 'proposals' && parts[1] && method === 'POST') {
      const action = parts[2]
      const result = action === 'apply' ? await applyProposal(parts[1]) : action === 'rollback' ? await rollbackProposal(parts[1]) : action === 'reject' ? rejectProposal(parts[1]) : null
      if (!result) return false
      sendJson(response, 200, result)
      return true
    }
    sendJson(response, 404, { error: 'Learning route not found.' })
    return true
  } catch (error) {
    sendJson(response, error.status ?? 500, { error: error.message })
    return true
  }
}
