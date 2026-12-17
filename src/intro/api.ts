import type { IntroScript, IntroTemplate } from './types'

const API_BASE = import.meta.env.VITE_API_URL || ''
const BASE = `${API_BASE}/api/intro`

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${BASE}${path}`, init)
  } catch {
    throw new Error('Cannot reach the FrameCut API server. Start it with "npm run api".')
  }
  const text = await response.text()
  let body: unknown = null
  try { body = text ? JSON.parse(text) : null } catch {}
  if (!response.ok || body === null) {
    const message = (body as { error?: string } | null)?.error
    throw new Error(message ?? `Request failed (HTTP ${response.status}).`)
  }
  return body as T
}

export interface IntroPlan {
  template: IntroTemplate
  script: IntroScript
  ui: { id: string; name: string; props: Record<string, unknown>; visible: boolean }[]
  reason: string
}

export const generatePlan = (prompt: string, context: Record<string, unknown>) =>
  request<IntroPlan>('/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt, context }),
  })

export const generateScript = (template: IntroTemplate, company: string, tagline: string, duration: number) =>
  request<IntroScript>('/script', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ template, company, tagline, duration }),
  })

export const renderIntro = (projectId: string, script: IntroScript, assets: any) =>
  request<{ runId: string; video: string; poster: string; duration: number }>(`/projects/${projectId}/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ script, assets }),
  })
