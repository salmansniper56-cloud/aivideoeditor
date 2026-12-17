export type WorkflowMode = 'editing' | 'hyperframes' | 'subtitles' | 'audio' | 'social' | 'image-to-video' | 'unknown'

export interface WorkflowDetectionResult {
  mode: WorkflowMode
  confidence: number
  reasoning: string
  suggestedPrompt?: string
}

const EDITING_KEYWORDS = ['edit', 'cut', 'trim', 'merge', 'combine', 'transition', 'subtitle', 'caption', 'music', 'audio', 'color', 'grade', 'footage', 'clip', 'video']
const HYPERFRAMES_KEYWORDS = ['hyperframes', 'generate', 'create', 'commercial', 'advertisement', 'motion graphics', 'animated', 'cinematic', 'product', 'futuristic', 'scene', 'storyboard']
const SUBTITLE_KEYWORDS = ['subtitle', 'caption', 'transcribe', 'text']
const AUDIO_KEYWORDS = ['audio', 'music', 'voiceover', 'voice', 'sound', 'mix']
const SOCIAL_KEYWORDS = ['reel', 'tiktok', 'instagram', 'youtube short', 'social', 'vertical']
const IMAGE_TO_VIDEO_KEYWORDS = ['image to video', 'photo to video', 'animate image']

export function detectWorkflow(prompt: string): WorkflowDetectionResult {
  const lower = prompt.toLowerCase()
  let scores: Record<WorkflowMode, number> = {
    editing: 0,
    hyperframes: 0,
    subtitles: 0,
    audio: 0,
    social: 0,
    'image-to-video': 0,
    unknown: 0,
  }

  EDITING_KEYWORDS.forEach((k) => { if (lower.includes(k)) scores.editing += 1 })
  HYPERFRAMES_KEYWORDS.forEach((k) => { if (lower.includes(k)) scores.hyperframes += 1 })
  SUBTITLE_KEYWORDS.forEach((k) => { if (lower.includes(k)) scores.subtitles += 1 })
  AUDIO_KEYWORDS.forEach((k) => { if (lower.includes(k)) scores.audio += 1 })
  SOCIAL_KEYWORDS.forEach((k) => { if (lower.includes(k)) scores.social += 1 })
  IMAGE_TO_VIDEO_KEYWORDS.forEach((k) => { if (lower.includes(k)) scores['image-to-video'] += 1 })

  const maxMode = Object.entries(scores).reduce((a, b) => (b[1] > a[1] ? b : a), ['unknown', 0]) as [WorkflowMode, number]
  const total = Object.values(scores).reduce((a, b) => a + b, 0)
  const confidence = total > 0 ? maxMode[1] / total : 0

  let reasoning = ''
  if (maxMode[0] === 'hyperframes' && scores.hyperframes >= 2) {
    reasoning = 'Detected programmatic video generation request — switching to HyperFrames workspace.'
  } else if (maxMode[0] === 'editing') {
    reasoning = 'Detected video editing request — switching to editing workspace.'
  } else if (maxMode[0] === 'subtitles') {
    reasoning = 'Detected subtitle/caption request.'
  } else if (maxMode[0] === 'audio') {
    reasoning = 'Detected audio editing request.'
  } else if (maxMode[0] === 'social') {
    reasoning = 'Detected social media clip request.'
  } else if (maxMode[0] === 'image-to-video') {
    reasoning = 'Detected image-to-video request.'
  } else {
    reasoning = 'No specific workflow detected — defaulting to editing workspace.'
  }

  return {
    mode: maxMode[0],
    confidence: Math.round(confidence * 100),
    reasoning,
  }
}
