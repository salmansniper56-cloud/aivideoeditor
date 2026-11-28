export type MediaKind = 'video' | 'image'

export interface Range {
  start: number
  end: number
}

export type AspectId = 'original' | '16:9' | '9:16' | '1:1' | '4:5'
export type FitMode = 'crop' | 'blur'
export type LookId = 'original' | 'enhance' | 'cinematic' | 'warm' | 'cool' | 'vintage' | 'mono' | 'vibrant' | 'moody'
export type CaptionStyle = 'bold' | 'highlight' | 'clean'
export type Quality = 'draft' | 'hd' | 'ultra'
export type EditorTab = 'edit' | 'captions' | 'color' | 'audio' | 'structure'

export interface MediaInfo {
  kind: MediaKind
  file: File
  url: string
  name: string
  duration: number
  width: number
  height: number
}

export interface Thumbnail {
  time: number
  url: string
}

export interface Analysis {
  thumbnails: Thumbnail[]
  scenes: number[]
  hasAudio: boolean
  /** 16 kHz mono samples, kept for transcription. */
  audio: Float32Array | null
  rms: Float32Array | null
  rmsWindow: number
  peaks: Float32Array | null
  peaksPerSecond: number
  silences: Range[]
  speechRatio: number
  speechRms: number
  averageLuma: number
}

export interface Word {
  text: string
  start: number
  end: number
}

export interface Transcript {
  words: Word[]
  language: string
  task: 'transcribe' | 'translate'
}

export interface FaceTrackPoint {
  time: number
  centerX: number
}

export interface Adjustments {
  brightness: number
  contrast: number
  saturation: number
  warmth: number
}

export interface EditState {
  /** Kept source ranges, in playback order. */
  segments: Range[]
  aspect: AspectId
  fit: FitMode
  /** Horizontal reframing offset for crops, from -1 (left) to 1 (right). */
  focusX: number
  faceTrack: FaceTrackPoint[] | null
  zoomCuts: boolean
  speed: number
  look: LookId
  adjust: Adjustments
  captions: { enabled: boolean; style: CaptionStyle; position: number }
  title: { enabled: boolean; text: string; duration: number }
  audio: { volume: number; normalize: boolean; muted: boolean; enhance: boolean }
}

export type StepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed' | 'cancelled'

export interface AgentStep {
  id: string
  label: string
  detail?: string
  status: StepStatus
}

export type ChatMessage =
  | {
      id: string
      role: 'user'
      text: string
      attachment?: { name: string; meta: string; thumb?: string }
    }
  | {
      id: string
      role: 'agent'
      heading: string
      groupLabel: string
      steps: AgentStep[]
      summary?: string
      chips?: string[]
      status: 'working' | 'done' | 'error' | 'cancelled'
      startedAt: number
      finishedAt?: number
    }
