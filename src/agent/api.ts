export interface AgentPlan {
  summary: string
  steps: Array<{ title: string; detail: string; tool: string }>
  needsApproval: string[]
}

export async function createAgentPlan(prompt: string): Promise<AgentPlan> {
  const response = await fetch('/api/platform/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || 'Agent service is unavailable.')
  return data.plan as AgentPlan
}

export interface AgentTaskResult {
  workspace: string
  summary: string
  events: Array<{ type: string; summary: string; result?: string }>
  artifacts?: Array<{ path: string; bytes: number }>
}

export function artifactUrl(workspace: string, artifactPath: string) {
  return `/api/platform/tasks/${encodeURIComponent(workspace)}/files/${artifactPath.split('/').map(encodeURIComponent).join('/')}`
}

export async function runAgentTask(prompt: string): Promise<AgentTaskResult> {
  const response = await fetch('/api/platform/tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || 'Cloud workspace is unavailable.')
  return data as AgentTaskResult
}
