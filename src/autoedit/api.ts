// Client for the server-side AI auto-edit pipeline (/api/autoedit).

export type Aspect = 'auto' | '16:9' | '9:16' | '1:1' | '4:5'
export type CaptionMode = 'auto' | 'on' | 'off'

export interface RunOptions {
  aspect: Aspect
  captions: CaptionMode
  targetDuration: number | null
}

export interface ClipFrame {
  t: number
  frame: string
  description: string
}

export interface Hyperframe {
  t: number
  shot: number
  motion: number
  quality: number
  energy: number
  desc: string
  shotType: string
  hasFace: boolean
  dominantHue: number | null
  isBoundary: boolean
}

export interface ServerClip {
  id: string
  name: string
  size: number
  kind?: 'video' | 'image' | 'audio' | 'unknown'
  duration?: number
  width?: number
  height?: number
  thumbnail?: string
  summary?: string
  audioType?: 'music' | 'voice' | null
  bpm?: number | null
  hasSpeech?: boolean
  frames?: ClipFrame[]
  hyperframes?: Hyperframe[]
  source?: string
  sourceUrl?: string
  creator?: string
}

export interface EdlSegment {
  clip: string
  start: number
  end: number
  speed: number
  transition: string
  transitionDuration: number
  motion: string
  audio: 'keep' | 'mute'
  volume: number
  note: string
}

export interface EdlText {
  text: string
  start: number
  end: number
  style: string
  position: string
}

export interface Edl {
  title: string
  summary: string
  format: { aspect: string; fit: string }
  look: string
  segments: EdlSegment[]
  texts: EdlText[]
  captions: { enabled: boolean; style: string }
  music: { clip: string; volume: number; duck: boolean; syncCuts: boolean; offset: number } | null
  audio: { normalize: boolean; enhanceSpeech: boolean; loudness: number }
  fadeIn: boolean
  fadeOut: boolean
  unsupported: string[]
  duration: number
}

export interface JobStep {
  id: string
  label: string
  model: string
  status: 'pending' | 'running' | 'done' | 'failed'
  detail: string
  startedAt?: string
}

export interface Job {
  id: string
  status: 'running' | 'done' | 'failed' | 'cancelled'
  prompt: string
  revise: boolean
  progress: number
  steps: JobStep[]
  log: { at: string; message: string }[]
  error?: string
  edl?: Edl
  warnings?: string[]
}

export interface RenderResult {
  runId: string
  prompt: string
  edl: Edl
  model: string
  warnings: string[]
  video: string
  poster: string
  srt: string | null
  edlUrl: string
  duration: number
  width: number
  height: number
  createdAt: string
}

export interface Project {
  id: string
  clips: ServerClip[]
  job: Job | null
  result: RenderResult | null
  history: { runId: string; prompt: string; createdAt: string; video: string; poster: string; title: string }[]
}

export interface PipelineStatus {
  configured: boolean
  stockConfigured: boolean
  models: { director: string; directorFallback: string; vision: string; audio: string }
}

export interface StockAsset {
  id: string
  kind: 'photo' | 'video'
  title: string
  creator: string
  sourceUrl: string
  previewUrl: string
  width: number | null
  height: number | null
  duration?: number | null
}

const API_BASE = import.meta.env.VITE_API_URL || ''
const BASE = `${API_BASE}/api/autoedit`

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${BASE}${path}`, init)
  } catch {
    throw new Error('Cannot reach the FrameCut API server. Start it with "npm run api".')
  }
  const text = await response.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    // Vite answers with HTML when the API server is not running.
  }
  if (!response.ok || body === null) {
    const message = (body as { error?: string } | null)?.error
    throw new Error(message ?? (response.status >= 500 || body === null ? 'The FrameCut API server is not running. Start it with "npm run api".' : `Request failed (HTTP ${response.status}).`))
  }
  return body as T
}

export const fileUrl = (projectId: string, relative: string) => `${BASE}/projects/${projectId}/files/${relative}`

export const getStatus = () => request<PipelineStatus>('/status')
export const createProject = () => request<Project>('/projects', { method: 'POST' })
export const getProject = (id: string) => request<Project>(`/projects/${id}`)
export const deleteClip = (id: string, clipId: string) => request<Project>(`/projects/${id}/clips/${clipId}`, { method: 'DELETE' })
export const cancelJob = (id: string) => request<{ ok: boolean }>(`/projects/${id}/cancel`, { method: 'POST' })
export const searchStock = (query: string, kind: StockAsset['kind']) =>
  request<{ results: StockAsset[] }>(`/stock/search?${new URLSearchParams({ query, kind })}`)
export const importStock = (projectId: string, asset: Pick<StockAsset, 'id' | 'kind'>) =>
  request<Project>(`/projects/${projectId}/stock-import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(asset),
  })

export function runEdit(id: string, body: { prompt: string; options: RunOptions; revise?: boolean; edl?: Edl }) {
  return request<Project>(`/projects/${id}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** Upload a file with progress (fetch has no upload progress, so use XHR). */
export function uploadClip(projectId: string, file: File, onProgress: (fraction: number) => void, signal?: AbortSignal) {
  return new Promise<{ id: string; name: string; size: number }>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', `${BASE}/projects/${projectId}/clips?name=${encodeURIComponent(file.name)}`)
    xhr.setRequestHeader('content-type', 'application/octet-stream')
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    }
    xhr.onload = () => {
      let body: { error?: string; id?: string } = {}
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        // ignore
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.id) resolve(body as { id: string; name: string; size: number })
      else reject(new Error(body.error ?? `Upload of ${file.name} failed (HTTP ${xhr.status}).`))
    }
    xhr.onerror = () => reject(new Error(`Upload of ${file.name} failed. Is the API server running?`))
    xhr.onabort = () => reject(new Error('Upload cancelled.'))
    signal?.addEventListener('abort', () => xhr.abort())
    xhr.send(file)
  })
}
