// The "director": a NIM LLM turns footage analysis + the user's prompt into an edit decision list (EDL).
import { chat, extractJson, models } from './nim.mjs'
import { learnedLookFilters, playbookForPrompt } from '../learning/store.mjs'

export const ASPECTS = ['original', '16:9', '9:16', '1:1', '4:5']
export const FITS = ['crop', 'blur']
export const BASE_LOOKS = ['original', 'enhance', 'cinematic', 'warm', 'cool', 'vintage', 'mono', 'vibrant', 'moody', 'teal-orange', 'film']
/** Built-in looks plus any color looks FrameCut has learned and verified (see server/learning). */
export const LOOKS = BASE_LOOKS // kept for older imports
export const allLooks = () => [...BASE_LOOKS, ...Object.keys(learnedLookFilters())]
export const TRANSITIONS = ['cut', 'fade', 'dissolve', 'fadeblack', 'fadewhite', 'wipeleft', 'wiperight', 'slideleft', 'slideright', 'slideup', 'slidedown', 'smoothleft', 'smoothright', 'circleopen', 'zoomin', 'radial', 'hblur', 'pixelize']
export const MOTIONS = ['none', 'push-in', 'pull-out', 'pan-left', 'pan-right']
export const CAPTION_STYLES = ['bold', 'highlight', 'clean']
export const TEXT_STYLES = ['title', 'lower-third', 'callout', 'end-card']

const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const num = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) ? Number(value) : fallback)
const oneOf = (value, list, fallback) => (list.includes(value) ? value : fallback)

const BASE_SYSTEM = () => `You are an award-winning professional video editor and director working inside an automated editing system.
You receive a footage log (every uploaded clip with shot descriptions from a vision model, quality/energy scores, timed speech transcripts, pauses, and music tempo) plus the user's creative brief. You return a complete edit decision list (EDL) as JSON. A renderer executes it exactly, so every number matters.

Editing craft you must apply:
- Start with a HOOK: the strongest, most energetic or most intriguing moment within the first 1-3 seconds (unless the brief asks for a slow/chronological story).
- Build a clear structure: hook -> context/setup -> progression/build -> payoff/climax -> clean ending (end-card, strong final shot or a resolved line).
- Arrange clips in the order that tells the best story: chronological for vlogs/events/tutorials, thematic or energy-driven for promos/montages/reels.
- Never cut in the middle of a spoken word or sentence. Use the transcript times: start a dialogue segment slightly (0.1-0.2s) before the sentence starts and end 0.15-0.3s after it ends. Remove long pauses, false starts, repeated takes (keep the last/best take) and filler.
- Prefer shots with quality >= 3. Skip frames flagged blurry/dark/shaky unless they are essential.
- Vary shot types (wide -> medium -> close-up) and avoid jump cuts between two nearly identical shots; if unavoidable, change motion (push-in) on the second.
- Pacing: fast/viral/hype = 0.6-2s B-roll shots; standard = 2-4s; cinematic/emotional = 3-7s with dissolves. Talking segments last as long as the sentence needs.
- Transitions: mostly hard cuts. Use dissolve/fade for time passing or emotional moments, fadeblack for openings/endings or chapter breaks, and flashy transitions (slide, zoomin, wipe, smooth*) only when the brief is energetic/playful. Transition duration 0.25-0.8s.
- Motion: use push-in/pull-out/pan on stills (images) and on static wide shots to add life; "none" on handheld or already-moving footage.
- If a music track exists, set syncCuts true for montage/B-roll edits so cuts land on beats, keep music volume ~0.25-0.4 under speech with duck true, or ~0.8-1.0 when there is no speech.
- If clips contain important speech and the brief does not say otherwise, keep their audio. Mute clip audio for pure B-roll that plays over music (audio: "mute").
- If footage has burnedInCaptions, do NOT enable captions (they would be duplicated). Place your text overlays away from existingOnScreenText areas.
- Captions are generated only from speech that is audible in the edit (segments with audio "keep"). If captions are wanted, keep the original audio on the segments whose speech should be captioned (duck the music under it).
- Captions: enable for talking content or social formats (9:16, 1:1, 4:5) unless the user says no. bold = punchy social, highlight = karaoke word highlight, clean = subtle documentary.
- Text overlays: a short title/hook text at the start when helpful, lower-thirds for names/places, an end-card with a call-to-action only when the brief implies one. Keep text short (max ~6 words per line). Do not place text overlays over the same time as captions at the bottom: use position "top" or "center" when captions are on.
- Format: 9:16 for TikTok/Reels/Shorts/Stories, 1:1 or 4:5 for feed posts, 16:9 for YouTube/landscape/cinematic. fit "crop" fills the frame (best for most); fit "blur" keeps the whole picture with a blurred background. When the footage orientation is the opposite of the target (portrait clips in 16:9, landscape clips in 9:16) cropping would throw away most of the frame: use "blur" unless the user explicitly asks to fill/crop or the subject is a single centred person.
- Look: choose a color look matching the mood (cinematic, teal-orange, film, warm, cool, moody, vibrant, vintage, mono, enhance, original).
- Respect a requested target duration within +/-10%. If none, choose what serves the content (social: 15-60s; story/vlog: keep all the good content).
- Every segment's start/end MUST be inside that clip's duration and in SOURCE seconds. For images use start 0 and end = how many seconds to hold it (1.5-5s).
- Only use clip ids from the footage log. You cannot generate new footage, AI images, voice-over or music; if the brief asks for something impossible, do the closest supported thing and list it in "unsupported".

Return ONLY a JSON object, no prose, in exactly this shape:
{
 "title": "short project title",
 "summary": "2-4 sentences explaining the creative approach and structure for the user",
 "format": {"aspect": "${ASPECTS.join('|')}", "fit": "crop|blur"},
 "look": "${allLooks().join('|')}",
 "segments": [
  {"clip": "c1", "start": 0.0, "end": 3.2, "speed": 1, "transition": "${TRANSITIONS.join('|')}", "transitionDuration": 0.4, "motion": "${MOTIONS.join('|')}", "audio": "keep|mute", "volume": 1, "note": "why this shot is here (max 12 words)"}
 ],
 "texts": [{"text": "...", "start": 0.2, "end": 2.8, "style": "${TEXT_STYLES.join('|')}", "position": "top|center|bottom"}],
 "captions": {"enabled": true, "style": "bold|highlight|clean"},
 "music": {"clip": "a1 or null", "volume": 0.3, "duck": true, "syncCuts": true, "offset": 0},
 "audio": {"normalize": true, "enhanceSpeech": true, "loudness": -14},
 "fadeIn": true,
 "fadeOut": true,
 "unsupported": []
}
"transition" is the transition INTO that segment from the previous one (ignored on the first segment). Text "start"/"end" are seconds on the FINAL edited timeline. speed 0.5 = slow motion, 2 = double speed.`

function compactClip(clip) {
  const base = {
    id: clip.id,
    file: clip.name,
    kind: clip.kind,
    duration: round(clip.duration, 2),
  }
  if (clip.kind === 'audio') {
    return {
      ...base,
      audioType: clip.audioType ?? 'unknown',
      ...(clip.beats ? { bpm: clip.beats.bpm, beatInterval: round(60 / clip.beats.bpm, 3), firstBeat: clip.beats.beats[0] } : {}),
      ...(clip.transcript?.length ? { speech: clip.transcript.map((s) => [s.start, s.end, s.text]) } : {}),
    }
  }
  const shots = (clip.samples ?? []).map((sample) => {
    const shot = clip.shots?.[sample.shot]
    return {
      t: sample.t,
      ...(shot ? { shot: [shot.start, shot.end] } : {}),
      desc: sample.description ?? '',
      type: sample.shotType ?? '',
      q: sample.quality ?? 3,
      e: sample.energy ?? 3,
      ...(sample.issues && sample.issues !== 'none' ? { issues: sample.issues } : {}),
    }
  })
  let speechChars = 0
  const speech = []
  for (const sentence of clip.transcript ?? []) {
    speechChars += sentence.text.length
    if (speechChars > 7000) break
    speech.push([sentence.start, sentence.end, sentence.text])
  }
  const pauses = (clip.silences ?? []).filter(([s, e]) => e - s >= 0.8).slice(0, 60)
  return {
    ...base,
    resolution: `${clip.width}x${clip.height}`,
    orientation: clip.width > clip.height ? 'landscape' : clip.width < clip.height ? 'portrait' : 'square',
    hasAudio: clip.hasAudio,
    ...(clip.meanVolume !== null && clip.meanVolume !== undefined ? { meanVolumeDb: clip.meanVolume } : {}),
    summary: clip.summary,
    ...(clip.burnedInCaptions ? { burnedInCaptions: true } : {}),
    ...(clip.onScreenText ? { existingOnScreenText: clip.onScreenText } : {}),
    shotCuts: clip.kind === 'video' ? (clip.shots ?? []).map((s) => s.start).slice(0, 120) : undefined,
    frames: shots,
    ...(speech.length ? { speech } : {}),
    ...(speech.length && pauses.length ? { pauses } : {}),
  }
}

function userMessage({ prompt, options, clips, previous }) {
  const constraints = {}
  if (options?.aspect && options.aspect !== 'auto') constraints.aspect = options.aspect
  if (options?.targetDuration) constraints.targetDurationSeconds = options.targetDuration
  if (options?.captions === 'on') constraints.captions = 'required'
  if (options?.captions === 'off') constraints.captions = 'disabled'
  const payload = {
    brief: prompt,
    ...(Object.keys(constraints).length ? { hardConstraints: constraints } : {}),
    footage: clips.map(compactClip),
  }
  if (previous) {
    payload.currentEdit = previous
    payload.instruction = 'This is a REVISION. The user already has the current edit above. Apply the brief as a change request to the current edit: keep everything the user did not ask to change, and return the full updated EDL.'
  }
  return JSON.stringify(payload)
}

/** Clean up and clamp an EDL so the renderer can always execute it. */
export function validateEdl(raw, clips, options = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('Director returned no edit plan.')
  const byId = new Map(clips.map((clip) => [clip.id, clip]))
  const warnings = []
  const edl = {
    title: String(raw.title ?? 'AI Edit').slice(0, 80),
    summary: String(raw.summary ?? '').slice(0, 800),
    format: {
      aspect: oneOf(raw.format?.aspect ?? raw.aspect, ASPECTS, '16:9'),
      fit: oneOf(raw.format?.fit ?? raw.fit, FITS, 'crop'),
    },
    look: oneOf(raw.look, allLooks(), 'enhance'),
    segments: [],
    texts: [],
    captions: { enabled: Boolean(raw.captions?.enabled), style: oneOf(raw.captions?.style, CAPTION_STYLES, 'bold') },
    music: null,
    audio: {
      normalize: raw.audio?.normalize !== false,
      enhanceSpeech: raw.audio?.enhanceSpeech !== false,
      loudness: clamp(num(raw.audio?.loudness, -14), -24, -9),
    },
    fadeIn: raw.fadeIn !== false,
    fadeOut: raw.fadeOut !== false,
    unsupported: Array.isArray(raw.unsupported) ? raw.unsupported.slice(0, 8).map((item) => String(item).slice(0, 120)) : [],
  }
  if (options.aspect && options.aspect !== 'auto' && ASPECTS.includes(options.aspect)) edl.format.aspect = options.aspect
  if (!FITS.includes(raw.format?.fit ?? raw.fit)) edl.format.fit = defaultFit(edl.format.aspect, clips)
  if (options.captions === 'on') edl.captions.enabled = true
  if (options.captions === 'off') edl.captions.enabled = false

  for (const [index, segment] of (Array.isArray(raw.segments) ? raw.segments : []).slice(0, 150).entries()) {
    const clip = byId.get(String(segment?.clip ?? ''))
    if (!clip || clip.kind === 'audio') {
      warnings.push(`Segment ${index + 1} referenced an unknown clip and was skipped.`)
      continue
    }
    let start = num(segment.start, 0)
    let end = num(segment.end, start + 3)
    if (clip.kind === 'image') {
      end = clamp(end - start, 0.6, 12)
      start = 0
    } else {
      start = clamp(start, 0, Math.max(0, clip.duration - 0.3))
      end = clamp(end, start, clip.duration)
      if (end - start < 0.3) {
        warnings.push(`Segment ${index + 1} was too short and was skipped.`)
        continue
      }
    }
    edl.segments.push({
      clip: clip.id,
      start: round(start, 3),
      end: round(end, 3),
      speed: clamp(num(segment.speed, 1), 0.25, 4),
      transition: oneOf(segment.transition, TRANSITIONS, 'cut'),
      transitionDuration: clamp(num(segment.transitionDuration, 0.4), 0.15, 1.5),
      motion: oneOf(segment.motion, MOTIONS, clip.kind === 'image' ? 'push-in' : 'none'),
      audio: clip.hasAudio && segment.audio !== 'mute' ? 'keep' : 'mute',
      volume: clamp(num(segment.volume, 1), 0, 2),
      note: String(segment.note ?? '').slice(0, 120),
    })
  }
  if (!edl.segments.length) throw new Error('The edit plan contained no usable segments.')

  // Music bed.
  const musicClip = raw.music?.clip ? byId.get(String(raw.music.clip)) : null
  if (musicClip?.kind === 'audio') {
    edl.music = {
      clip: musicClip.id,
      volume: clamp(num(raw.music.volume, 0.35), 0, 1.5),
      duck: raw.music.duck !== false,
      syncCuts: Boolean(raw.music.syncCuts) && Boolean(musicClip.beats?.beats?.length),
      offset: clamp(num(raw.music.offset, 0), 0, Math.max(0, musicClip.duration - 1)),
    }
  } else if (raw.music?.clip) warnings.push('Music track not found; rendering without music.')

  if (edl.music?.syncCuts) snapToBeats(edl, byId.get(edl.music.clip), byId)

  // Transitions can't be longer than ~45% of the shorter neighbour.
  const durations = edl.segments.map((s) => (s.end - s.start) / s.speed)
  edl.segments.forEach((segment, i) => {
    if (i === 0) {
      segment.transition = 'cut'
      return
    }
    if (segment.transition === 'cut') return
    const limit = 0.45 * Math.min(durations[i], durations[i - 1])
    if (limit < 0.15) segment.transition = 'cut'
    else segment.transitionDuration = round(Math.min(segment.transitionDuration, limit), 3)
  })

  if (edl.captions.enabled) {
    const audibleSpeech = edl.segments.some((segment) => segment.audio === 'keep' && (byId.get(segment.clip)?.transcript ?? []).some((s) => s.end > segment.start && s.start < segment.end))
    if (!audibleSpeech) warnings.push('Captions are on, but no shot in this edit keeps its spoken audio, so there is nothing to caption. Ask to keep the original voice to get captions.')
  }

  const total = timelineDuration(edl)
  for (const text of (Array.isArray(raw.texts) ? raw.texts : []).slice(0, 24)) {
    const content = String(text?.text ?? '').trim().slice(0, 90)
    if (!content) continue
    const style = oneOf(text.style, TEXT_STYLES, 'title')
    const minimum = Math.min(total, style === 'end-card' ? 2 : 1.2)
    let start = clamp(num(text.start, 0), 0, Math.max(0, total - 0.5))
    let end = clamp(num(text.end, start + 2.5), start + 0.5, total)
    if (end - start < minimum) {
      end = Math.min(total, start + minimum)
      start = Math.max(0, end - minimum)
    }
    edl.texts.push({ text: content, start: round(start), end: round(end), style, position: oneOf(text.position, ['top', 'center', 'bottom'], 'center') })
  }
  edl.duration = round(total, 2)
  return { edl, warnings }
}

const ASPECT_RATIO = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:5': 4 / 5 }

/** Blur-fit when most visual footage would lose over ~40% of the frame to a crop. */
function defaultFit(aspect, clips) {
  const target = ASPECT_RATIO[aspect]
  const visual = clips.filter((clip) => (clip.kind === 'video' || clip.kind === 'image') && clip.width && clip.height)
  if (!target || !visual.length) return 'crop'
  const lossy = visual.filter((clip) => {
    const ratio = clip.width / clip.height
    return Math.min(ratio, target) / Math.max(ratio, target) < 0.6
  })
  return lossy.length > visual.length / 2 ? 'blur' : 'crop'
}

/** Adjust B-roll segment lengths so cuts land on the music beat grid. Speech segments are left intact. */
function snapToBeats(edl, music, byId) {
  const interval = 60 / music.beats.bpm
  const speechIn = (clip, start, end) => (clip.transcript ?? []).some((s) => s.end > start && s.start < end)
  let cursor = Math.max(0, (music.beats.beats[0] ?? 0) - edl.music.offset)
  for (const segment of edl.segments) {
    const clip = byId.get(segment.clip)
    const out = (segment.end - segment.start) / segment.speed
    if (segment.audio === 'keep' && speechIn(clip, segment.start, segment.end)) {
      cursor += out
      continue
    }
    const nextBeat = Math.max(1, Math.round((cursor + out) / interval)) * interval
    // Stills and the final shot need room to breathe: at least 2 beats.
    const minBeats = clip.kind === 'image' || segment === edl.segments[edl.segments.length - 1] ? 2 : 0.5
    const wanted = Math.max(interval * minBeats, nextBeat - cursor)
    const available = clip.kind === 'image' ? 12 : (clip.duration - segment.start) / segment.speed
    const final = Math.min(wanted, available)
    segment.end = round(segment.start + final * segment.speed, 3)
    cursor += final
  }
}

export function timelineDuration(edl) {
  let total = 0
  edl.segments.forEach((segment, i) => {
    total += (segment.end - segment.start) / segment.speed
    if (i > 0 && segment.transition !== 'cut') total -= segment.transitionDuration
  })
  return total
}

/** Deterministic fallback edit when the LLM fails: best-quality moments from every clip, in upload order. */
export function fallbackEdl(clips, options = {}) {
  const visual = clips.filter((clip) => clip.kind !== 'audio')
  const segments = []
  for (const clip of visual) {
    if (clip.kind === 'image') {
      segments.push({ clip: clip.id, start: 0, end: 3, transition: 'dissolve', motion: 'push-in' })
      continue
    }
    const ranked = [...(clip.samples ?? [])].sort((a, b) => (b.quality ?? 3) + (b.energy ?? 3) - ((a.quality ?? 3) + (a.energy ?? 3)))
    const picks = ranked.slice(0, Math.max(1, Math.ceil(clip.duration / 20))).sort((a, b) => a.t - b.t)
    for (const pick of picks) {
      const start = Math.max(0, pick.t - 1.5)
      segments.push({ clip: clip.id, start, end: Math.min(clip.duration, start + 4), transition: 'cut' })
    }
    if (!picks.length) segments.push({ clip: clip.id, start: 0, end: Math.min(clip.duration, 6), transition: 'cut' })
  }
  const music = clips.find((clip) => clip.kind === 'audio' && clip.audioType === 'music')
  return validateEdl(
    {
      title: 'Auto edit',
      summary: 'The AI director was unavailable, so a simple best-moments edit was assembled from every clip in upload order.',
      format: { aspect: options.aspect && options.aspect !== 'auto' ? options.aspect : '16:9', fit: 'crop' },
      look: 'enhance',
      segments,
      captions: { enabled: false },
      music: music ? { clip: music.id, volume: 0.35, duck: true, syncCuts: false } : null,
    },
    clips,
    options,
  ).edl
}

/** Ask the director model for an EDL; retries once with validation feedback, then falls back to a smaller model. */
export async function direct({ prompt, options, clips, previous, signal, log }) {
  const messages = [
    // Techniques the self-learning loop has collected are appended to the director's instructions.
    { role: 'system', content: BASE_SYSTEM() + playbookForPrompt(prompt) },
    { role: 'user', content: userMessage({ prompt, options, clips, previous }) },
  ]
  const attempts = [
    { model: models.director, thinking: true, maxTokens: 16384 },
    { model: models.director, thinking: true, maxTokens: 16384, feedback: true },
    { model: models.directorFallback, thinking: false, maxTokens: 8192 },
  ]
  let lastError
  for (const attempt of attempts) {
    if (attempt.feedback && !lastError) continue
    try {
      log(`Planning the edit with ${attempt.model.split('/').pop()}${attempt.feedback ? ' (retry)' : ''}`)
      const convo = attempt.feedback ? [...messages, { role: 'user', content: `Your previous answer could not be used: ${lastError.message}. Return ONLY the corrected JSON EDL.` }] : messages
      const content = await chat({ model: attempt.model, messages: convo, maxTokens: attempt.maxTokens, temperature: 0.6, thinking: attempt.thinking, stream: true, timeoutMs: 360_000, signal })
      const { edl, warnings } = validateEdl(extractJson(content), clips, options)
      return { edl, warnings, model: attempt.model }
    } catch (error) {
      if (signal?.aborted) throw error
      lastError = error
      log(`Director attempt failed: ${error.message.split('\n')[0]}`)
    }
  }
  log('Falling back to an automatic best-moments edit.')
  return { edl: fallbackEdl(clips, options), warnings: [`AI director failed: ${lastError?.message ?? 'unknown error'}`], model: 'fallback' }
}
