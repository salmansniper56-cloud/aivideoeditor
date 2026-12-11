// Client for the conversational editor agent (/api/agent on the FrameCut API server).
import type { Analysis, EditState, MediaInfo, Transcript } from './types'
import type { Intent } from './planner'

export interface AgentTurn {
  role: 'user' | 'assistant'
  text: string
}

export interface AgentAnswer {
  reply: string
  intent: Intent | null
  suggestions: string[]
  model: string
}

const API_BASE = import.meta.env.VITE_API_URL || ''

let checked: { value: boolean; at: number; error?: string } = { value: false, at: 0 }

/** Check API readiness, caching its result or configuration error for 20 seconds. */
async function agentAvailable(signal: AbortSignal) {
  if (Date.now() - checked.at < 20_000) {
    if (checked.error) throw new Error(checked.error)
    return checked.value
  }
  let value = false
  let error: string | undefined
  try {
    const status = await fetch(`${API_BASE}/api/status`, { signal })
    if (!status.ok) {
      error = `FrameCut AI status returned HTTP ${status.status}.`
    } else if (!status.headers.get('content-type')?.includes('application/json')) {
      error = 'FrameCut AI status did not return JSON.'
    } else {
      const json = (await status.json()) as { configured?: unknown; agent?: unknown }
      value = json.configured === true && json.agent === true
      if (!value && 'error' in json && typeof json.error === 'string') error = json.error
    }
  } catch (reason) {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
    if (reason instanceof SyntaxError) error = 'FrameCut AI status returned invalid JSON.'
  }
  checked = { value, at: Date.now(), error }
  if (error) throw new Error(error)
  return value
}

const round = (n: number) => Math.round(n * 10) / 10

/** A compact description of the video and the current edit, so the agent knows what it is working with. */
export function editorContext(media: MediaInfo, edit: EditState, analysis: Analysis | null, transcript: Transcript | null) {
  const kept = edit.segments.reduce((sum, s) => sum + (s.end - s.start), 0)
  const text = transcript?.words.map((w) => w.text).join(' ') ?? ''
  return {
    media: { kind: media.kind, fileName: media.name, durationSeconds: round(media.duration), width: media.width, height: media.height, orientation: media.width > media.height ? 'landscape' : media.width < media.height ? 'portrait' : 'square' },
    currentEdit: {
      aspect: edit.aspect,
      fit: edit.fit,
      speed: edit.speed,
      look: edit.look,
      keptSeconds: round(kept / (edit.speed || 1)),
      segments: edit.segments.length,
      captions: edit.captions.enabled ? edit.captions.style : 'off',
      title: edit.title.enabled ? edit.title.text : 'off',
      punchInZooms: edit.zoomCuts,
      faceTracking: Boolean(edit.faceTrack?.length),
      audio: edit.audio,
    },
    ...(analysis
      ? {
          analysis: {
            scenes: analysis.scenes.length,
            hasAudio: analysis.hasAudio,
            pauses: analysis.silences.length,
            pauseSeconds: round(analysis.silences.reduce((sum, r) => sum + (r.end - r.start), 0)),
            speechOrSoundPercent: Math.round(analysis.speechRatio * 100),
            brightness: analysis.averageLuma < 0.3 ? 'dark' : analysis.averageLuma > 0.65 ? 'bright' : 'normal',
          },
        }
      : {}),
    ...(text ? { transcript: { language: transcript?.language, text: text.slice(0, 3000) } } : {}),
  }
}

/**
 * Ask the agent. Returns null when no agent server is available (the editor then uses its local planner).
 */
export async function askAgent(prompt: string, history: AgentTurn[], context: unknown, signal: AbortSignal): Promise<AgentAnswer | null> {
  if (!(await agentAvailable(signal))) return null
  const response = await fetch(`${API_BASE}/api/agent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt, history: history.slice(-12), context }),
    signal,
  })
  const json = (await response.json().catch(() => ({}))) as Partial<AgentAnswer> & { error?: string }
  if (!response.ok) throw new Error(json.error || `The FrameCut agent failed (${response.status}).`)
  return { reply: String(json.reply ?? ''), intent: (json.intent as Intent | null) ?? null, suggestions: json.suggestions ?? [], model: String(json.model ?? '') }
}

/** An intent that only lists unsupported requests changes nothing. */
export function intentHasEdits(intent: Intent | null): intent is Intent {
  return Boolean(intent && Object.entries(intent).some(([key, value]) => key !== 'unsupported' && value !== undefined))
}
