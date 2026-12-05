import type { EditState, MediaInfo } from './types'
import { isEmptyIntent, parsePrompt, type Intent } from './planner'

const ASPECTS = ['original', '16:9', '9:16', '1:1', '4:5']
const FITS = ['crop', 'blur']
const LOOKS = ['original', 'enhance', 'cinematic', 'warm', 'cool', 'vintage', 'mono', 'vibrant', 'moody']
const CAPTION_STYLES = ['bold', 'highlight', 'clean']
const INTENT_KEYS = [
  'removePauses', 'removeFillers', 'targetDuration', 'highlights', 'aspect', 'fit', 'captions', 'captionsOff',
  'faceTracking', 'title', 'titleOff', 'look', 'zoom', 'speed', 'volume', 'mute', 'unmute',
  'normalize', 'enhanceAudio', 'restoreCuts', 'reset', 'unsupported',
]

export interface PlannedIntent {
  intent: Intent
  mode: 'nvidia' | 'local'
  detail: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

function readIntent(value: unknown): Intent {
  if (!isRecord(value) || Object.keys(value).some((key) => !INTENT_KEYS.includes(key))) throw new Error('Nemotron returned an invalid edit plan.')
  const intent: Intent = { unsupported: [] }
  if (value.unsupported !== undefined) {
    if (!Array.isArray(value.unsupported) || value.unsupported.length > 8 || value.unsupported.some((item) => typeof item !== 'string' || item.length > 80)) {
      throw new Error('Nemotron returned invalid unsupported-capability details.')
    }
    intent.unsupported = value.unsupported
  }
  if (value.removePauses !== undefined) {
    if (!isRecord(value.removePauses) || !numberInRange(value.removePauses.minSilence, 0.1, 10) || typeof value.removePauses.aggressive !== 'boolean') {
      throw new Error('Nemotron returned invalid pause-removal settings.')
    }
    intent.removePauses = { minSilence: value.removePauses.minSilence, aggressive: value.removePauses.aggressive }
  }
  if (value.targetDuration !== undefined) {
    if (!numberInRange(value.targetDuration, 3, 3600)) throw new Error('Nemotron returned an invalid target duration.')
    intent.targetDuration = value.targetDuration
  }
  if (value.highlights !== undefined) {
    if (typeof value.highlights !== 'boolean') throw new Error('Nemotron returned an invalid highlights setting.')
    intent.highlights = value.highlights
  }
  if (value.removeFillers !== undefined) {
    if (typeof value.removeFillers !== 'boolean') throw new Error('Nemotron returned an invalid filler-removal setting.')
    intent.removeFillers = value.removeFillers
  }
  if (value.aspect !== undefined) {
    if (typeof value.aspect !== 'string' || !ASPECTS.includes(value.aspect)) throw new Error('Nemotron returned an unsupported aspect ratio.')
    intent.aspect = value.aspect as Intent['aspect']
  }
  if (value.fit !== undefined) {
    if (typeof value.fit !== 'string' || !FITS.includes(value.fit)) throw new Error('Nemotron returned an unsupported fit mode.')
    intent.fit = value.fit as Intent['fit']
  }
  if (value.captions !== undefined) {
    if (!isRecord(value.captions)) throw new Error('Nemotron returned invalid caption settings.')
    const captions: NonNullable<Intent['captions']> = {}
    if (value.captions.style !== undefined) {
      if (typeof value.captions.style !== 'string' || !CAPTION_STYLES.includes(value.captions.style)) throw new Error('Nemotron returned an unsupported caption style.')
      captions.style = value.captions.style as NonNullable<Intent['captions']>['style']
    }
    if (value.captions.task !== undefined) {
      if (value.captions.task !== 'transcribe' && value.captions.task !== 'translate') throw new Error('Nemotron returned an unsupported caption task.')
      captions.task = value.captions.task
    }
    if (value.captions.language !== undefined) {
      if (typeof value.captions.language !== 'string' || !/^[a-z]{2,3}$/.test(value.captions.language)) throw new Error('Nemotron returned an invalid caption language.')
      captions.language = value.captions.language
    }
    intent.captions = captions
  }
  for (const key of ['captionsOff', 'faceTracking', 'titleOff', 'zoom', 'mute', 'unmute', 'normalize', 'enhanceAudio', 'restoreCuts', 'reset'] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'boolean') throw new Error(`Nemotron returned an invalid ${key} setting.`)
      intent[key] = value[key]
    }
  }
  if (value.title !== undefined) {
    if (!isRecord(value.title) || (value.title.text !== undefined && (typeof value.title.text !== 'string' || value.title.text.length > 70))) {
      throw new Error('Nemotron returned invalid title text.')
    }
    intent.title = { text: value.title.text as string | undefined }
  }
  if (value.look !== undefined) {
    if (typeof value.look !== 'string' || !LOOKS.includes(value.look)) throw new Error('Nemotron returned an unsupported color look.')
    intent.look = value.look as Intent['look']
  }
  if (value.speed !== undefined) {
    if (!numberInRange(value.speed, 0.5, 3)) throw new Error('Nemotron returned an invalid playback speed.')
    intent.speed = value.speed
  }
  if (value.volume !== undefined) {
    if (!numberInRange(value.volume, 0.1, 2)) throw new Error('Nemotron returned an invalid volume.')
    intent.volume = value.volume
  }
  return intent
}

function localPlan(prompt: string): PlannedIntent {
  return {
    intent: parsePrompt(prompt),
    mode: 'local',
    detail: 'NVIDIA NIM is not configured; using FrameCut’s local planner.',
  }
}

export async function planIntent(prompt: string, media: MediaInfo, edit: EditState, signal: AbortSignal, onProgress: (detail: string) => void): Promise<PlannedIntent> {
  let status: Response
  try {
    status = await fetch('/api/status', { signal })
  } catch {
    if (signal.aborted) throw new DOMException('Planning cancelled', 'AbortError')
    return localPlan(prompt)
  }
  if (!status.ok || !status.headers.get('content-type')?.includes('application/json')) return localPlan(prompt)
  const availability = await status.json() as { configured?: unknown; model?: unknown }
  if (availability.configured !== true) return localPlan(prompt)

  onProgress(`Planning with NVIDIA Nemotron${typeof availability.model === 'string' ? ` · ${availability.model}` : ''}`)
  const response = await fetch('/api/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      prompt,
      context: {
        media: { kind: media.kind, duration: media.duration, width: media.width, height: media.height },
        edit: {
          aspect: edit.aspect,
          fit: edit.fit,
          speed: edit.speed,
          look: edit.look,
          captionsEnabled: edit.captions.enabled,
          faceTrackingEnabled: Boolean(edit.faceTrack?.length),
          segmentCount: edit.segments.length,
        },
      },
    }),
    signal,
  })
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    throw new Error(typeof result?.error === 'string' ? result.error : `NVIDIA NIM planning failed (${response.status}).`)
  }
  const result = await response.json() as { intent?: unknown }
  const intent = readIntent(result.intent)
  if (isEmptyIntent(intent) && !intent.unsupported.length) throw new Error('Nemotron returned no actionable edit plan.')
  return { intent, mode: 'nvidia', detail: 'Edit plan validated and ready.' }
}
