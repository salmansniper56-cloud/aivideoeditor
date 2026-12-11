// Persistent store for everything the AI learns: techniques (the "playbook"), learned color looks,
// code proposals, the URLs it has already read, and a run log. Everything is plain JSON on disk so you
// can inspect, edit or delete it by hand.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const LEARNING_DIR = path.resolve(process.env.LEARNING_DIR || path.join(process.cwd(), '.framecut-learning'))
const FILE = path.join(LEARNING_DIR, 'knowledge.json')

const EMPTY = () => ({
  version: 1,
  techniques: [],
  looks: [],
  proposals: [],
  seenUrls: {},
  runs: [],
  topicCursor: 0,
})

let cache = null

export function loadKnowledge() {
  if (cache) return cache
  try {
    cache = existsSync(FILE) ? { ...EMPTY(), ...JSON.parse(readFileSync(FILE, 'utf8')) } : EMPTY()
  } catch (error) {
    console.error('[learning] knowledge.json is unreadable, starting fresh:', error.message)
    cache = EMPTY()
  }
  return cache
}

export function saveKnowledge() {
  if (!cache) return
  mkdirSync(LEARNING_DIR, { recursive: true })
  const tmp = `${FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(cache, null, 1))
  renameSync(tmp, FILE)
}

export const newId = (prefix) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

// ------------------------------------------------------------ read helpers used by the editing pipeline

const words = (text) => new Set(String(text).toLowerCase().match(/[a-z]{4,}/g) ?? [])

/** Enabled learned looks: { name: ffmpegFilter }. */
export function learnedLookFilters() {
  const out = {}
  for (const look of loadKnowledge().looks) if (look.enabled && look.verified) out[look.name] = look.filter
  return out
}

/**
 * Techniques for the director prompt: the most trusted ones, boosted when they share words with the brief.
 * Returns an empty string when nothing has been learned yet.
 */
export function playbookForPrompt(brief = '', limit = Number(process.env.LEARNING_PROMPT_TECHNIQUES || 12)) {
  const { techniques, looks } = loadKnowledge()
  const briefWords = words(brief)
  const ranked = techniques
    .filter((t) => t.enabled)
    .map((t) => {
      let overlap = 0
      for (const w of words(`${t.title} ${t.whenToUse} ${t.category}`)) if (briefWords.has(w)) overlap++
      return { t, score: t.confidence + Math.min(4, t.sources.length - 1) + 2 * overlap + t.usedCount * 0.05 }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
  const lookLines = looks.filter((l) => l.enabled && l.verified).map((l) => `- "${l.name}": ${l.description}`)
  if (!ranked.length && !lookLines.length) return ''
  for (const { t } of ranked) t.usedCount = (t.usedCount ?? 0) + 1
  let text = '\n\nLearned techniques (collected by FrameCut from editing guides; apply them when they fit the brief, never against the brief or the rules above):\n'
  text += ranked.map(({ t }) => `- [${t.category}] ${t.rule}${t.whenToUse ? ` (when: ${t.whenToUse})` : ''}`).join('\n')
  if (lookLines.length) text += `\nExtra color looks you may choose in "look":\n${lookLines.join('\n')}`
  return text
}
