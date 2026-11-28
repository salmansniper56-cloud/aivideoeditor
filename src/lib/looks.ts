import type { Adjustments, LookId } from './types'

interface LookDefinition {
  id: LookId
  name: string
  brightness?: number
  contrast?: number
  saturate?: number
  sepia?: number
  grayscale?: number
  hue?: number
  tint?: { color: string; alpha: number }
  vignette?: number
}

export interface Grade {
  filter: string
  tints: { color: string; alpha: number }[]
  vignette: number
}

export const LOOKS: LookDefinition[] = [
  { id: 'original', name: 'Original' },
  { id: 'enhance', name: 'Enhance', brightness: 1.05, contrast: 1.08, saturate: 1.16 },
  { id: 'cinematic', name: 'Cinematic', brightness: 0.96, contrast: 1.16, saturate: 0.84, tint: { color: '#1f6b78', alpha: 0.22 }, vignette: 0.38 },
  { id: 'warm', name: 'Golden', brightness: 1.03, saturate: 1.12, tint: { color: '#ff8a3d', alpha: 0.24 } },
  { id: 'cool', name: 'Cool', saturate: 0.96, tint: { color: '#3d7dff', alpha: 0.22 } },
  { id: 'vintage', name: 'Vintage', brightness: 1.05, contrast: 0.9, saturate: 0.72, sepia: 0.32, tint: { color: '#ffd29a', alpha: 0.16 }, vignette: 0.3 },
  { id: 'mono', name: 'Mono', contrast: 1.2, grayscale: 1 },
  { id: 'vibrant', name: 'Vibrant', brightness: 1.03, contrast: 1.1, saturate: 1.45 },
  { id: 'moody', name: 'Moody', brightness: 0.88, contrast: 1.2, saturate: 0.74, tint: { color: '#2c3e66', alpha: 0.26 }, vignette: 0.46 },
]

export const neutralAdjustments: Adjustments = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 }

export function lookName(id: LookId) {
  return LOOKS.find((look) => look.id === id)?.name ?? 'Original'
}

/** Combines a look preset with manual adjustments into canvas-ready grading values. */
export function buildGrade(lookId: LookId, adjust: Adjustments): Grade {
  const look = LOOKS.find((item) => item.id === lookId) ?? LOOKS[0]
  const brightness = (look.brightness ?? 1) * (1 + adjust.brightness / 100)
  const contrast = (look.contrast ?? 1) * (1 + adjust.contrast / 100)
  const saturate = (look.saturate ?? 1) * (1 + adjust.saturation / 100)
  const parts = [`brightness(${brightness.toFixed(3)})`, `contrast(${contrast.toFixed(3)})`, `saturate(${saturate.toFixed(3)})`]
  if (look.sepia) parts.push(`sepia(${look.sepia})`)
  if (look.grayscale) parts.push(`grayscale(${look.grayscale})`)
  if (look.hue) parts.push(`hue-rotate(${look.hue}deg)`)
  const tints = look.tint ? [look.tint] : []
  if (adjust.warmth !== 0) tints.push({ color: adjust.warmth > 0 ? '#ff9640' : '#3c8cff', alpha: Math.abs(adjust.warmth) / 220 })
  const filter = parts.join(' ')
  return { filter: filter === 'brightness(1.000) contrast(1.000) saturate(1.000)' ? 'none' : filter, tints, vignette: look.vignette ?? 0 }
}
