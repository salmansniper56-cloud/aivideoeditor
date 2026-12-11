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
  content: string
  turnId?: string
  at: string
}

export interface Chat extends ChatSummary {
  messages: StoredMessage[]
  turns: { id: string; files: { path: string }[]; undone?: boolean }[]
}

export interface AdminStatus {
  model: string
  configured: boolean
  apiRunning: boolean
  settings: { autoRunCommands: boolean }
  chats: ChatSummary[]
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api/admin${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', 'x-admin-token': adminToken.get(), ...(init.headers ?? {}) },
    })
  } catch {
    throw new AdminError('Cannot reach the admin agent. Start it with "npm run admin".', 0)
  }
  const json = await response.json().catch(() => ({}))
  if (!response.ok) throw new AdminError(json.error || (response.status === 502 || response.status === 504 ? 'The admin agent is not running. Start it with "npm run admin".' : `Request failed (${response.status})`), response.status)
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
  settings: (patch: { autoRunCommands?: boolean }) => call('/settings', { method: 'POST', body: JSON.stringify(patch) }),
  restartApi: () => call('/restart-api', { method: 'POST', body: '{}' }),

  /** Send a message and receive the agent's work live as server-sent events. */
  async send(chatId: string, text: string, onEvent: (event: string, data: Record<string, unknown>) => void) {
    let response: Response
    try {
      response = await fetch(`/api/admin/chats/${chatId}/messages`, {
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
    const reader = response.body.getReader()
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
  },
}
