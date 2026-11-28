import type { Range } from './types'

export const FPS = 30

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** HH:MM:SS:FF at 30 fps, matching broadcast-style editor timecode. */
export function formatTimecode(seconds: number) {
  const safe = Math.max(0, seconds)
  const totalFrames = Math.floor(safe * FPS + 1e-6)
  const frames = totalFrames % FPS
  const totalSeconds = Math.floor(totalFrames / FPS)
  const pad = (n: number) => n.toString().padStart(2, '0')
  return `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor(totalSeconds / 60) % 60)}:${pad(totalSeconds % 60)}:${pad(frames)}`
}

/** Compact duration such as 0:42 or 1:02:05. */
export function formatDuration(seconds: number) {
  const safe = Math.max(0, Math.round(seconds))
  const h = Math.floor(safe / 3600)
  const m = Math.floor(safe / 60) % 60
  const s = safe % 60
  return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}` : `${m}:${s.toString().padStart(2, '0')}`
}

export function formatSeconds(seconds: number) {
  return seconds < 10 ? `${seconds.toFixed(1)}s` : `${Math.round(seconds)}s`
}

export function formatBytes(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e8 ? 0 : 1)} MB`
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`
}

export function totalDuration(segments: Range[]) {
  return segments.reduce((sum, segment) => sum + (segment.end - segment.start), 0)
}

export function segmentIndexAt(segments: Range[], time: number) {
  return segments.findIndex((segment) => time >= segment.start - 1e-3 && time < segment.end)
}

/** Maps a source time to edited-timeline time; gaps snap to the next kept segment. */
export function sourceToOutput(segments: Range[], time: number) {
  let offset = 0
  for (const segment of segments) {
    if (time < segment.start) return offset
    if (time < segment.end) return offset + (time - segment.start)
    offset += segment.end - segment.start
  }
  return offset
}

export function outputToSource(segments: Range[], output: number) {
  if (segments.length === 0) return 0
  let remaining = Math.max(0, output)
  for (const segment of segments) {
    const length = segment.end - segment.start
    if (remaining < length) return segment.start + remaining
    remaining -= length
  }
  return segments[segments.length - 1].end
}

export function normalizeRanges(ranges: Range[], duration: number) {
  const sorted = ranges
    .map((range) => ({ start: clamp(range.start, 0, duration), end: clamp(range.end, 0, duration) }))
    .filter((range) => range.end - range.start > 0.01)
    .sort((a, b) => a.start - b.start)
  const merged: Range[] = []
  for (const range of sorted) {
    const last = merged[merged.length - 1]
    // Only overlapping ranges merge; touching ranges stay separate clips.
    if (last && range.start < last.end - 0.001) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  return merged
}

export function complement(ranges: Range[], duration: number) {
  const gaps: Range[] = []
  let cursor = 0
  for (const range of normalizeRanges(ranges, duration)) {
    if (range.start - cursor > 0.01) gaps.push({ start: cursor, end: range.start })
    cursor = range.end
  }
  if (duration - cursor > 0.01) gaps.push({ start: cursor, end: duration })
  return gaps
}

export function subtractRange(ranges: Range[], removed: Range) {
  const result: Range[] = []
  for (const range of ranges) {
    if (removed.end <= range.start || removed.start >= range.end) {
      result.push(range)
      continue
    }
    if (removed.start > range.start) result.push({ start: range.start, end: removed.start })
    if (removed.end < range.end) result.push({ start: removed.end, end: range.end })
  }
  return result.filter((range) => range.end - range.start > 0.05)
}
