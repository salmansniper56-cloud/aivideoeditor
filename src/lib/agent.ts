import { detectSilences, keepSegmentsFromSilences, selectHighlights } from './analysis'
import { buildGroups } from './captions'
import { trackFaces } from './faceTracking'
import { lookName } from './looks'
import { languageName, type Intent } from './planner'
import { aspectRatioOf } from './renderer'
import { clamp, formatDuration, formatSeconds, normalizeRanges, subtractRange, totalDuration } from './time'
import type { Analysis, EditState, MediaInfo, Range, Transcript, Word } from './types'

export type CursorTarget = 'preview' | 'video' | 'audio' | 'captions' | 'title'

export interface StepHandle {
  update(detail: string): void
  done(detail?: string): void
  skip(detail: string): void
  fail(detail: string): void
  cancel(): void
}

export interface StepReporter {
  begin(label: string, target?: CursorTarget): StepHandle
}

export interface AgentContext {
  media: MediaInfo
  analysis: Analysis
  transcript: Transcript | null
  defaultLanguage: string
  ensureTranscript: (language: string, task: 'transcribe' | 'translate', onProgress: (detail: string) => void, signal: AbortSignal) => Promise<Transcript>
  signal: AbortSignal
}

export interface AgentResult {
  next: EditState
  summary: string
  chips: string[]
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      window.clearTimeout(timer)
      reject(new DOMException('Action cancelled', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

const throwIfAborted = (signal: AbortSignal) => {
  if (signal.aborted) throw new DOMException('Action cancelled', 'AbortError')
}

export function initialEditState(media: MediaInfo): EditState {
  return {
    segments: media.kind === 'video' ? [{ start: 0, end: media.duration }] : [],
    aspect: 'original',
    fit: 'crop',
    focusX: 0,
    faceTrack: null,
    zoomCuts: false,
    speed: 1,
    look: 'original',
    adjust: { brightness: 0, contrast: 0, saturation: 0, warmth: 0 },
    captions: { enabled: false, style: 'bold', position: 0.78 },
    title: { enabled: false, text: '', duration: 3 },
    audio: { volume: 1, normalize: false, muted: false, enhance: false },
  }
}

export function intersectRanges(a: Range[], b: Range[]) {
  const result: Range[] = []
  for (const x of a) for (const y of b) {
    const start = Math.max(x.start, y.start)
    const end = Math.min(x.end, y.end)
    if (end - start > 0.05) result.push({ start, end })
  }
  return result.sort((p, q) => p.start - q.start)
}

/** Splits long segments into roughly `every`-second beats, snapping to word gaps when possible. */
export function splitForRhythm(segments: Range[], words: Word[], every = 4) {
  const result: Range[] = []
  for (const segment of segments) {
    let start = segment.start
    while (segment.end - start > every * 1.5) {
      let cut = start + every
      const gap = words.find((word, index) => {
        const next = words[index + 1]
        return next && word.end >= cut - 1.2 && word.end <= cut + 1.2 && next.start - word.end >= 0.05
      })
      if (gap) cut = gap.end
      result.push({ start, end: cut })
      start = cut
    }
    result.push({ start, end: segment.end })
  }
  return result
}

export function prettifyName(name: string) {
  return name
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .slice(0, 48)
}

/** Picks a hook from the transcript: the first question, otherwise the first sentence. */
export function hookFromWords(words: Word[]) {
  const sentences: string[] = []
  let current: string[] = []
  for (const word of words) {
    current.push(word.text.trim())
    if (/[.!?]$/.test(word.text.trim())) {
      sentences.push(current.join(' '))
      current = []
    }
  }
  if (current.length) sentences.push(current.join(' '))
  const pick = sentences.find((sentence) => sentence.endsWith('?') && sentence.split(' ').length <= 12) ?? sentences[0] ?? ''
  const tokens = pick.split(' ')
  if (tokens.length <= 9) return pick.replace(/[,;:.]$/, '')
  // Prefer ending the hook at a natural comma rather than mid-phrase.
  const comma = tokens.findIndex((token, index) => index >= 2 && index < 9 && /,$/.test(token))
  return comma >= 0 ? tokens.slice(0, comma + 1).join(' ').replace(/,$/, '') : `${tokens.slice(0, 8).join(' ')}…`
}

function joinList(items: string[]) {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function suggestionChips(media: MediaInfo, edit: EditState, analysis: Analysis | null) {
  const chips: string[] = []
  if (media.kind === 'video') {
    if (analysis?.hasAudio && edit.segments.length <= 1 && (analysis.silences.length ?? 0) > 0) chips.push('Remove the pauses')
    if (analysis?.hasAudio && !edit.captions.enabled) chips.push('Add bold captions')
    if (!edit.faceTrack) chips.push('Track the face in vertical video')
    if (edit.aspect === 'original' && media.width >= media.height) chips.push('Make it vertical for Reels')
    if (!edit.zoomCuts) chips.push('Add punch-in zooms')
    if (media.duration > 40 && totalDuration(edit.segments) > 35) chips.push('Cut it to the best 30 seconds')
    if (chips.length < 3) chips.push('Make it viral')
  } else {
    if (edit.look === 'original') chips.push('Give it a cinematic look', 'Make the colors vibrant')
    if (edit.aspect === 'original') chips.push('Crop it for Instagram 4:5')
    if (!edit.title.enabled) chips.push('Add a title')
  }
  return chips.slice(0, 4)
}

/** Executes a parsed request step by step, reporting progress like a working editor. */
export async function executeIntent(intent: Intent, current: EditState, ctx: AgentContext, report: StepReporter): Promise<AgentResult> {
  const { media, analysis, signal } = ctx
  const isVideo = media.kind === 'video'
  let next: EditState = structuredClone(current)
  let transcript = ctx.transcript
  const actions: string[] = []
  const notes: string[] = []
  const startLength = totalDuration(current.segments) / current.speed
  const run = async (label: string, target: CursorTarget, work: (step: StepHandle) => Promise<void> | void) => {
    const handle = report.begin(label, target)
    let settled = false
    const step: StepHandle = {
      update: handle.update,
      done: (detail?: string) => {
        settled = true
        handle.done(detail)
      },
      skip: (detail: string) => {
        settled = true
        handle.skip(detail)
      },
      fail: (detail: string) => {
        settled = true
        notes.push(`${label} didn’t finish: ${detail.replace(/\.?$/, '.')}`)
        handle.fail(detail)
      },
      cancel: () => {
        settled = true
        handle.cancel()
      },
    }
    const started = performance.now()
    try {
      throwIfAborted(signal)
      await work(step)
      throwIfAborted(signal)
      if (!settled) step.done()
    } catch (error) {
      if (signal.aborted) {
        step.cancel()
        throw error
      }
      step.fail(error instanceof Error ? error.message : 'Something went wrong')
    }
    const elapsed = performance.now() - started
    if (elapsed < 280) await pause(280 - elapsed, signal)
  }

  const videoOnly = intent.removePauses || intent.removeFillers || intent.targetDuration || intent.highlights || intent.captions || intent.captionsOff || intent.faceTracking !== undefined || intent.zoom !== undefined || intent.speed || intent.mute || intent.unmute || intent.volume || intent.normalize || intent.enhanceAudio || intent.restoreCuts
  if (!isVideo && videoOnly) notes.push('Pacing, filler-word removal, captions, speed and audio edits apply to videos, so I focused on the visual changes.')

  if (intent.reset) {
    await run('Reverting to the original', 'preview', (step) => {
      next = initialEditState(media)
      step.done('All edits cleared')
    })
    actions.push('reverted everything to the original')
  }

  if (isVideo && intent.restoreCuts && !intent.reset) {
    await run('Restoring removed footage', 'video', (step) => {
      const restored = media.duration - totalDuration(next.segments)
      next.segments = [{ start: 0, end: media.duration }]
      step.done(restored > 0.05 ? `Brought back ${formatSeconds(restored)}` : 'Nothing was removed')
    })
    actions.push('restored the full clip')
  }

  if (isVideo && intent.removePauses) {
    const { minSilence, aggressive } = intent.removePauses
    await run(aggressive ? 'Tightening the pacing' : 'Removing pauses', 'audio', (step) => {
      if (!analysis.hasAudio || !analysis.rms) return step.skip('No audio track to analyze')
      step.update('Measuring speech and silence')
      const silences = detectSilences(analysis.rms, minSilence, analysis.rmsWindow)
      const kept = keepSegmentsFromSilences(media.duration, silences, aggressive ? 0.08 : 0.12)
      const before = totalDuration(next.segments)
      const updated = intersectRanges(next.segments, kept)
      const saved = before - totalDuration(updated)
      if (saved < 0.1 || updated.length === 0) return step.done(`No pauses longer than ${minSilence}s found`)
      const cuts = silences.filter((silence) => next.segments.some((segment) => silence.end > segment.start && silence.start < segment.end)).length
      next.segments = updated
      step.done(`Cut ${cuts} ${cuts === 1 ? 'pause' : 'pauses'} · saved ${formatSeconds(saved)}`)
      actions.push(`removed ${cuts} ${cuts === 1 ? 'pause' : 'pauses'} (${formatSeconds(saved)})`)
    })
  }

  if (isVideo && (intent.targetDuration || intent.highlights)) {
    const length = totalDuration(next.segments)
    const target = intent.targetDuration ?? clamp(Math.round(length * 0.4), 15, 60)
    await run(`Selecting the best ${formatSeconds(target)}`, 'video', (step) => {
      if (length <= target + 0.5) return step.skip(`Already ${formatDuration(length)}, under ${formatSeconds(target)}`)
      step.update('Scoring moments by speech energy and scene changes')
      const phrases = analysis.rms ? intersectRanges(next.segments, keepSegmentsFromSilences(media.duration, detectSilences(analysis.rms, 0.35, analysis.rmsWindow))) : next.segments
      const picked = selectHighlights(phrases.length ? phrases : next.segments, analysis.rms, target, analysis.scenes)
      next.segments = picked
      step.done(`Kept ${picked.length} ${picked.length === 1 ? 'moment' : 'moments'} · ${formatDuration(totalDuration(picked))}`)
      actions.push(`picked the ${picked.length} strongest ${picked.length === 1 ? 'moment' : 'moments'} to fit ${formatSeconds(target)}`)
    })
  }

  if (intent.aspect || intent.fit) {
    const aspect = intent.aspect ?? next.aspect
    await run(`Reframing to ${aspect === 'original' ? 'the original size' : aspect}`, 'preview', (step) => {
      next.aspect = aspect
      if (intent.fit) next.fit = intent.fit
      else if (aspect === '9:16' && media.width > media.height * 1.5 && !transcript?.words.length && analysis.speechRatio < 0.3) next.fit = 'blur'
      step.done(next.fit === 'blur' ? 'Full frame with a blurred background fill' : 'Centered crop that fills the frame')
      actions.push(`reframed it to ${aspect}${next.fit === 'blur' ? ' with a blurred background' : ''}`)
    })
  }

  if (isVideo && intent.faceTracking === false) {
    await run('Stopping face tracking', 'video', (step) => {
      next.faceTrack = null
      step.done('Automatic reframing turned off')
      actions.push('stopped face tracking')
    })
  } else if (isVideo && intent.faceTracking === true) {
    await run('Tracking the face', 'video', async (step) => {
      step.update('Loading the on-device face detector')
      const points = await trackFaces(
        media.url,
        media.duration,
        signal,
        (done, total) => step.update(`Tracking faces · ${done} of ${total} frames`),
        (status) => step.update(status),
      )
      throwIfAborted(signal)
      if (!points.length) {
        notes.push('No face was detected in the sampled frames.')
        return step.skip('No face was detected in the sampled frames')
      }
      next.faceTrack = points
      if (next.aspect === 'original' && media.width > media.height * 1.15) {
        next.aspect = '9:16'
      }
      if (Math.abs(media.width / media.height - aspectRatioOf(next.aspect, media.width, media.height)) > 0.02) next.fit = 'crop'
      step.done(`Tracked a face in ${points.length} frames · crop follows movement`)
      actions.push(`tracked the face across ${points.length} video moments`)
      if (next.aspect === '9:16') actions.push('reframed the video vertically')
    })
  }

  if (isVideo && intent.speed && intent.speed !== next.speed) {
    await run(`Changing speed to ${intent.speed}×`, 'video', (step) => {
      next.speed = intent.speed!
      step.done(`New length ${formatDuration(totalDuration(next.segments) / next.speed)}`)
      actions.push(`set the speed to ${intent.speed}×`)
    })
  }

  if (intent.look) {
    await run(`Applying the ${lookName(intent.look)} look`, 'preview', (step) => {
      next.look = intent.look!
      if (intent.look === 'original') next.adjust = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 }
      step.done(intent.look === 'original' ? 'Colors reset' : 'Color grade applied to every frame')
      actions.push(intent.look === 'original' ? 'reset the colors' : `applied the ${lookName(intent.look!)} look`)
    })
  }

  if (isVideo && (intent.mute || intent.unmute || intent.volume || intent.normalize || intent.enhanceAudio)) {
    await run('Balancing the audio', 'audio', (step) => {
      if (!analysis.hasAudio) return step.skip('This video has no audio track')
      const changes: string[] = []
      if (intent.mute) {
        next.audio.muted = true
        changes.push('muted')
      }
      if (intent.unmute) {
        next.audio.muted = false
        changes.push('unmuted')
      }
      if (intent.volume) {
        next.audio.volume = intent.volume
        changes.push(`volume ${Math.round(intent.volume * 100)}%`)
      }
      if (intent.enhanceAudio) {
        next.audio.enhance = true
        changes.push('voice cleanup')
      }
      if (intent.normalize) {
        next.audio.normalize = true
        changes.push('levels normalized')
      }
      step.done(capitalize(changes.join(' · ')))
      actions.push(intent.mute ? 'muted the audio' : intent.enhanceAudio ? `applied voice cleanup${intent.normalize ? ' and normalized the levels' : ''}; clipped audio may remain distorted` : intent.normalize ? 'balanced the audio levels' : intent.unmute ? 'turned the audio back on' : 'adjusted the volume')
    })
  }

  if (isVideo && intent.captionsOff) {
    await run('Removing captions', 'captions', (step) => {
      next.captions.enabled = false
      step.done('Captions hidden')
      actions.push('removed the captions')
    })
  }

  const needsTitleHook = intent.title && !intent.title.text
  if (isVideo && (intent.captions || intent.removeFillers || (needsTitleHook && analysis.hasAudio && !transcript))) {
    const language = intent.captions?.language ?? transcript?.language ?? ctx.defaultLanguage
    const task = intent.captions?.task ?? 'transcribe'
    await run('Transcribing speech', 'captions', async (step) => {
      if (!analysis.hasAudio || !analysis.audio) return step.skip('No speech to transcribe')
      if (transcript && transcript.language === language && transcript.task === task) return step.done(`Using existing transcript · ${transcript.words.length} words`)
      transcript = await ctx.ensureTranscript(language, task, (detail) => step.update(detail), signal)
      if (!transcript.words.length) return step.done('No speech detected')
      step.done(`${transcript.words.length} words · ${task === 'translate' ? 'translated to English' : languageName(language)}`)
    })
  }

  if (isVideo && intent.removeFillers) {
    await run('Removing filler words', 'captions', (step) => {
      if (!analysis.hasAudio || !transcript?.words.length) return step.skip('No timestamped speech is available')
      const fillers = transcript.words.filter((word) => /^(?:um+|uh+|erm+|er+|hmm+|mm+)$/.test(word.text.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '')))
      if (!fillers.length) return step.done('No recognized filler words found')
      const before = totalDuration(next.segments)
      for (const word of fillers) {
        next.segments = subtractRange(next.segments, { start: word.start, end: word.end })
      }
      const saved = before - totalDuration(next.segments)
      step.done(`Cut ${fillers.length} recognized ${fillers.length === 1 ? 'filler word' : 'filler words'}`)
      actions.push(`removed ${fillers.length} recognized filler ${fillers.length === 1 ? 'word' : 'words'}${saved > 0.05 ? ` (${formatSeconds(saved)})` : ''}`)
    })
  }

  if (isVideo && intent.captions) {
    const style = intent.captions.style ?? next.captions.style
    await run('Styling captions', 'captions', (step) => {
      if (!transcript?.words.length) return step.skip('Captions need detected speech')
      next.captions = { ...next.captions, enabled: true, style, position: next.aspect === '9:16' ? 0.7 : 0.8 }
      const lines = buildGroups(transcript.words, style).length
      const styleName = style === 'bold' ? 'Bold pop' : style === 'highlight' ? 'Highlight' : 'Clean'
      step.done(`${lines} lines · ${styleName} style`)
      actions.push(`added ${lines} word-timed caption lines in the ${styleName} style`)
    })
  }

  if (isVideo && intent.zoom !== undefined) {
    await run(intent.zoom ? 'Adding punch-in zooms' : 'Removing zooms', 'video', (step) => {
      next.zoomCuts = intent.zoom!
      if (intent.zoom && next.segments.length < 3) next.segments = splitForRhythm(next.segments, transcript?.words ?? [])
      const cuts = Math.max(0, next.segments.length - 1)
      step.done(intent.zoom ? `Alternating 1.0× and 1.15× across ${cuts} ${cuts === 1 ? 'cut' : 'cuts'}` : 'Steady framing restored')
      actions.push(intent.zoom ? `added punch-in zooms on ${cuts} ${cuts === 1 ? 'cut' : 'cuts'}` : 'removed the zooms')
    })
  }

  if (intent.titleOff) {
    await run('Removing the title', 'title', (step) => {
      next.title.enabled = false
      step.done('Title hidden')
      actions.push('removed the title')
    })
  } else if (intent.title) {
    await run('Writing the hook title', 'title', (step) => {
      const text = intent.title?.text || (transcript?.words.length ? hookFromWords(transcript.words) : '') || prettifyName(media.name)
      next.title = { ...next.title, enabled: true, text }
      step.done(`“${text}”`)
      actions.push(`added the title “${text}”`)
    })
  }

  next.segments = isVideo ? normalizeRanges(next.segments, media.duration) : next.segments
  if (isVideo && next.zoomCuts && current.segments.length !== next.segments.length && next.segments.length < 3) next.segments = splitForRhythm(next.segments, transcript?.words ?? [])
  if (isVideo && next.segments.length === 0) next.segments = [{ start: 0, end: media.duration }]

  if (intent.unsupported.length) notes.push(`${capitalize(joinList(intent.unsupported))} ${intent.unsupported.length === 1 ? 'isn’t' : 'aren’t'} supported in this editor yet.`)

  const endLength = totalDuration(next.segments) / next.speed
  const lengthLine = isVideo && Math.abs(endLength - startLength) > 0.4 ? ` Your edit is now ${formatDuration(endLength)} (was ${formatDuration(startLength)}).` : ''
  const closing = isVideo ? 'Play it back, or ask for another change.' : 'Ask for another change, or export when you’re ready.'
  const summary = actions.length
    ? `Done.${lengthLine} I ${joinList(actions)}.${notes.length ? ` ${notes.join(' ')}` : ''} ${closing}`
    : `${notes.join(' ') || 'I couldn’t find anything to change for that request.'} Try asking me to remove pauses or filler words, add captions, reframe for Reels, punch in on cuts, or change the look.`
  return { next, summary, chips: suggestionChips(media, next, analysis) }
}
