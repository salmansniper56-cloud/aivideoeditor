import type { CaptionStyle, Word } from './types'

export interface CaptionGroup {
  id: number
  start: number
  end: number
  /** End of on-screen display, held briefly to avoid flicker between phrases. */
  displayEnd: number
  words: Word[]
}

export interface CaptionFrame {
  words: { text: string; active: boolean }[]
  style: CaptionStyle
  position: number
}

export function buildGroups(words: Word[], style: CaptionStyle): CaptionGroup[] {
  const maxWords = style === 'clean' ? 7 : 3
  const groups: CaptionGroup[] = []
  let current: Word[] = []
  words.forEach((word, index) => {
    current.push(word)
    const next = words[index + 1]
    const text = word.text.trim()
    const sentenceBreak = /[.!?;:]$/.test(text) || (/,$/.test(text) && current.length >= 2)
    const gap = next ? next.start - word.end : Infinity
    if (current.length >= maxWords || sentenceBreak || gap > 0.6 || !next) {
      groups.push({ id: groups.length, start: current[0].start, end: word.end, displayEnd: word.end, words: current })
      current = []
    }
  })
  groups.forEach((group, index) => {
    const next = groups[index + 1]
    group.displayEnd = next ? Math.min(next.start, group.end + 0.45) : group.end + 0.45
  })
  return groups
}

export function groupAt(groups: CaptionGroup[], time: number) {
  let low = 0
  let high = groups.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (groups[mid].start <= time) low = mid + 1
    else high = mid - 1
  }
  const group = groups[high]
  return group && time < group.displayEnd ? group : null
}

export function captionFrameAt(groups: CaptionGroup[], time: number, style: CaptionStyle, position: number): CaptionFrame | null {
  const group = groupAt(groups, time)
  if (!group) return null
  return {
    style,
    position,
    words: group.words.map((word, index) => {
      const next = group.words[index + 1]
      return { text: word.text.trim(), active: time >= word.start && time < (next ? next.start : group.displayEnd) }
    }),
  }
}

/** Replaces a caption group's words with edited text, spreading the original timing evenly. */
export function replaceGroupText(words: Word[], group: CaptionGroup, text: string): Word[] {
  const tokens = text.split(/\s+/).filter(Boolean)
  const startIndex = words.indexOf(group.words[0])
  if (startIndex < 0) return words
  const span = Math.max(0.1, group.end - group.start)
  const replacement = tokens.map((token, index) => ({
    text: token,
    start: group.start + (span * index) / tokens.length,
    end: group.start + (span * (index + 1)) / tokens.length,
  }))
  return [...words.slice(0, startIndex), ...replacement, ...words.slice(startIndex + group.words.length)]
}
