// Client for the self-learning API (/api/learning).

export interface Source {
  url: string
  title: string
  at: string
}

export interface Technique {
  id: string
  title: string
  category: string
  rule: string
  whenToUse: string
  confidence: number
  sources: Source[]
  enabled: boolean
  usedCount: number
  createdAt: string
}

export interface LearnedLook {
  id: string
  name: string
  description: string
  filter: string
  verified: boolean
  enabled: boolean
  source: Source
}

export interface ProposalEdit {
  file: string
  search: string
  replace: string
}

export interface Proposal {
  id: string
  title: string
  summary: string
  idea: { title: string; description: string; source?: Source }
  edits: ProposalEdit[]
  risk: string[]
  status: 'pending' | 'applied' | 'rejected' | 'failed' | 'rolled-back'
  error?: string
  createdAt: string
}

export interface LearningRun {
  id: string
  startedAt: string
  finishedAt?: string
  topics: string[]
  pages: number
  newTechniques: number
  newLooks: number
  newProposals: number
  errors: string[]
}

export interface LearningStatus {
  enabled: boolean
  configured: boolean
  running: boolean
  searchProvider: string
  intervalHours: number
  nextRunAt: string | null
  lastRun: LearningRun | null
  counts: { techniques: number; activeTechniques: number; looks: number; pendingProposals: number; pagesRead: number }
  topics: string[]
  log: { at: string; message: string }[]
}

export interface LearningState {
  status: LearningStatus
  techniques: Technique[]
  looks: LearnedLook[]
  proposals: Proposal[]
  runs: LearningRun[]
}

const API_BASE = import.meta.env.VITE_API_URL || ''

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}/api/learning${path}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  })
  const json = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(json.error || `Request failed (${response.status}). Is "npm run api" running?`)
  return json as T
}

export const learningApi = {
  state: () => request<LearningState>(''),
  run: (topic?: string) => request<{ status: LearningStatus }>('/run', { method: 'POST', body: JSON.stringify({ topic }) }),
  cancel: () => request<{ status: LearningStatus }>('/cancel', { method: 'POST', body: '{}' }),
  addTopic: (topic: string) => request('/topics', { method: 'POST', body: JSON.stringify({ topic }) }),
  removeTopic: (topic: string) => request('/topics', { method: 'DELETE', body: JSON.stringify({ topic }) }),
  setTechnique: (id: string, patch: { enabled?: boolean; rule?: string }) => request(`/techniques/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteTechnique: (id: string) => request(`/techniques/${id}`, { method: 'DELETE', body: '{}' }),
  setLook: (id: string, patch: { enabled?: boolean }) => request(`/looks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteLook: (id: string) => request(`/looks/${id}`, { method: 'DELETE', body: '{}' }),
  proposal: (id: string, action: 'apply' | 'reject' | 'rollback') => request<{ restartRequired?: boolean }>(`/proposals/${id}/${action}`, { method: 'POST', body: '{}' }),
}
