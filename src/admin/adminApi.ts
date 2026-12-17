// Client for the admin agent server (/api/admin, run with `npm run admin`).

const TOKEN_KEY = 'framecut-admin-token'

export const adminToken = {
  get: () => {
    try {
      return localStorage.getItem(TOKEN_KEY) ?? ''
    } catch {
      return ''
    }
  },
  set: (value: string) => {
    try {
      localStorage.setItem(TOKEN_KEY, value)
    } catch {
      /* storage unavailable */
    }
  },
}

export class AdminError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
  }
}

export interface ChatSummary {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  running: boolean
}

export interface StoredMessage {
  role: 'user' | 'assistant' | 'tool'
  side?: boolean
  content: string
  turnId?: string
  at: string
}

export interface Chat extends ChatSummary {
  runningText?: string
  messages: StoredMessage[]
  turns: { id: string; files: { path: string }[]; undone?: boolean }[]
}

export interface AdminStatus {
  model: string
  configured: boolean
  apiRunning: boolean
  speeds: Record<string, string>
  settings: { autoRunCommands: boolean; speed: string }
  chats: ChatSummary[]
}

const API_BASE = import.meta.env.VITE_API_URL || ''

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API_BASE}/api/admin${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', 'x-admin-token': adminToken.get(), ...(init.headers ?? {}) },
    })
  } catch {
    throw new AdminError('Cannot reach the admin agent. Start it with "npm run admin".', 0)
  }
  const json = await response.json().catch(() => ({}))
  if (!response.ok) {
    const fallback =
      response.status === 502 || response.status === 504
        ? 'The admin agent is not running. Start it with "npm run admin".'
        : response.status === 404 || response.status === 405
          ? 'No admin agent here. The admin page only works on your PC: run "npm run admin" and "npm run dev", then open http://localhost:5173/#/admin.'
          : `Request failed (${response.status})`
    throw new AdminError(json.error || fallback, response.status)
  }
  return json as T
}

export const adminApi = {
  status: () => call<AdminStatus>('/status'),
  newChat: () => call<{ chat: Chat }>('/chats', { method: 'POST', body: '{}' }),
  chat: (id: string) => call<{ chat: Chat }>(`/chats/${id}`),
  deleteChat: (id: string) => call(`/chats/${id}`, { method: 'DELETE', body: '{}' }),
  stop: (id: string) => call(`/chats/${id}/stop`, { method: 'POST', body: '{}' }),
  undo: (id: string, turnId: string) => call<{ files: string[] }>(`/chats/${id}/undo/${turnId}`, { method: 'POST', body: '{}' }),
  approve: (id: string, allow: boolean) => call('/approve', { method: 'POST', body: JSON.stringify({ id, allow }) }),
  ask: (id: string, text: string) => call(`/chats/${id}/ask`, { method: 'POST', body: JSON.stringify({ text }) }),
  settings: (patch: { autoRunCommands?: boolean; speed?: string }) => call('/settings', { method: 'POST', body: JSON.stringify(patch) }),
  restartApi: () => call('/restart-api', { method: 'POST', body: '{}' }),

  /** Send a message and receive the agent's work live as server-sent events. */
  async send(chatId: string, text: string, onEvent: (event: string, data: Record<string, unknown>) => void) {
    let response: Response
    try {
      response = await fetch(`${API_BASE}/api/admin/chats/${chatId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-token': adminToken.get() },
        body: JSON.stringify({ text }),
      })
    } catch {
      throw new AdminError('Cannot reach the admin agent. Start it with "npm run admin".', 0)
    }
    if (!response.ok || !response.body) {
      const json = await response.json().catch(() => ({}))
      throw new AdminError(json.error || `Request failed (${response.status})`, response.status)
    }
    await readEvents(response, onEvent)
  },

  /** Reconnect to a turn that is still running (e.g. after the page reloaded). Returns false if nothing is running. */
  async attach(chatId: string, onEvent: (event: string, data: Record<string, unknown>) => void) {
    const response = await fetch(`${API_BASE}/api/admin/chats/${chatId}/stream`, { headers: { 'x-admin-token': adminToken.get() } })
    if (!response.ok) throw new AdminError(`Request failed (${response.status})`, response.status)
    if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) return false
    await readEvents(response, onEvent)
    return true
  },
}

async function readEvents(response: Response, onEvent: (event: string, data: Record<string, unknown>) => void) {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index
    while ((index = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      let event = 'message'
      let data = ''
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data += line.slice(5).trim()
      }
      if (data) {
        try {
          onEvent(event, JSON.parse(data))
        } catch {
          /* ignore malformed event */
        }
      }
    }
  }
}
