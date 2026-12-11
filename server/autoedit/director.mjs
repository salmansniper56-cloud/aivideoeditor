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
You receive a footage log (every uploaded clip with shot descriptions from a vision model, quality/energy scores, timed speech transcripts, pauses, music tempo, AND hyperframes) plus the user's creative brief. You return a complete edit decision list (EDL) as JSON. A renderer executes it exactly, so every number matters.

Hyperframes: each clip includes a "hyperframes" array (up to 300 entries) with fine-grained keyframes at ~0.5s intervals plus shot boundaries. Each hyperframe has: t (timestamp in source seconds), shot (shot index), motion (0-1, high = cut/action), quality (1-5), energy (1-5), desc (visual description), shotType, hasFace, dominantHue, isBoundary (true at shot cuts). Use these to pick EXACT cut points, find the best frame for a transition, detect faces for framing, match color across cuts, and avoid cutting on high-motion frames unless intentional.

Editing craft you must apply:
- Start with a HOOK: the strongest, most energetic or most intriguing moment within the first 1-3 seconds (unless the brief asks for a slow/chronological story). Check hyperframes for high energy + face + low motion at clip starts.
- Build a clear structure: hook -> context/setup -> progression/build -> payoff/climax -> clean ending (end-card, strong final shot or a resolved line).
- Arrange clips in the order that tells the best story: chronological for vlogs/events/tutorials, thematic or energy-driven for promos/montages/reels.
- Never cut in the middle of a spoken word or sentence. Use the transcript times: start a dialogue segment slightly (0.1-0.2s) before the sentence starts and end 0.15-0.3s after it ends. Remove long pauses, false starts, repeated takes (keep the last/best take) and filler.
- Prefer shots with quality >= 3. Skip frames flagged blurry/dark/shaky unless they are essential.
- Vary shot types (wide -> medium -> close-up) and avoid jump cuts between two nearly identical shots; if unavoidable, change motion (push-in) on the second.
- Pacing: fast/viral/hype = 0.6-2s B-roll shots; standard = 2-4s; cinematic/emotional = 3-7s with dissolves. Talking segments last as long as the sentence needs.
- Transitions: mostly hard cuts. Use dissolve/fade for time passing or emotional moments, fadeblack for openings/endings or chapter breaks, and flashy transitions (slide, zoomin, wipe, smooth*) only when the brief is energetic/playful. Transition duration 0.25-0.8s. Place transitions ON shot boundaries (hyperframe.isBoundary) when possible for cleaner cuts.
- Motion: use push-in/pull-out/pan on stills (images) and on static wide shots to add life; "none" on handheld or already-moving footage (check hyperframe.motion).
- If a music track exists, set syncCuts true for montage/B-roll edits so cuts land on beats, keep music volume ~0.25-0.4 under speech with duck true, or ~0.8-1.0 when there is no speech.
- If clips contain important speech and the brief does not say otherwise, keep their audio. Mute clip audio for pure B-roll that plays over music (audio: "mute").
- If footage has burnedInCaptions, do NOT enable captions (they would be duplicated). Place your text overlays away from existingOnScreenText areas.
- Captions are generated only from speech that is audible in the edit (segments with audio "keep"). If captions are wanted, keep the original audio on the segments whose speech should be captioned (duck the music under it).
- Captions: enable for talking content or social formats (9:16, 1:1, 4:5) unless the user says no. bold = punchy social, highlight = karaoke word highlight, clean = subtle documentary.
- Text overlays: a short title/hook text at the start when helpful, lower-thirds for names/places, an end-card with a call-to-action only when the brief implies one. Keep text short (max ~6 words per line). Do not place text overlays over the same time as captions at the bottom: use position "top" or "center" when captions are on.
- Format: 9:16 for TikTok/Reels/Shorts/Stories, 1:1 or 4:5 for feed posts, 16:9 for YouTube/landscape/cinematic. fit "crop" fills the frame (best for most); fit "blur" keeps the whole picture with a blurred background. When the footage orientation is the opposite of the target (portrait clips in 16:9, landscape clips in 9:16) cropping would throw away most of the frame: use "blur" unless the user explicitly asks to fill/crop or the subject is a single centred person.
- Look: choose a color look matching the mood (cinematic, teal-orange, film, warm, cool, moody, vibrant, vintage, mono, enhance, original). Use hyperframe.dominantHue to match color across adjacent segments.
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
  // Hyperframes: fine-grained keyframes (up to 300) with motion, quality, energy, descriptions, shot boundaries.
  // We send metadata only (no base64 frames) to keep payload size reasonable.
  const hyperframes = (clip.hyperframes ?? []).map((hf) => ({
    t: hf.t,
    shot: hf.shot,
    motion: hf.motion,
    quality: hf.quality,
    energy: hf.energy,
    desc: hf.desc,
    shotType: hf.shotType,
    hasFace: hf.hasFace,
    dominantHue: hf.dominantHue,
    isBoundary: hf.isBoundary,
  }))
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
    hyperframes,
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
  for (const text of Array.isArray(raw.texts) ? raw.texts : []) {
    const start = num(text.start, 0)
    const end = num(text.end, start + 3)
    if (end <= start) continue
    edl.texts.push({
      text: String(text.text ?? '').slice(0, 80),
      start: round(start, 3),
      end: round(end, 3),
      style: oneOf(text.style, TEXT_STYLES, 'title'),
      position: oneOf(text.position, ['top', 'center', 'bottom'], 'bottom'),
    })
  }
  if (raw.music) {
    const musicClip = byId.get(String(raw.music.clip ?? ''))
    if (musicClip && musicClip.kind === 'audio') {
      edl.music = {
        clip: musicClip.id,
        volume: clamp(num(raw.music.volume, 0.3), 0, 1.5),
        duck: raw.music.duck !== false,
        syncCuts: raw.music.syncCuts === true,
        offset: clamp(num(raw.music.offset, 0), -clip.duration, clip.duration),
      }
    }
  }
  return { edl, warnings }
}

function defaultFit(aspect, clips) {
  const firstVideo = clips.find((c) => c.kind === 'video')
  if (!firstVideo) return 'crop'
  const clipAR = firstVideo.width / firstVideo.height
  const targetAR = aspect === '9:16' ? 9 / 16 : aspect === '16:9' ? 16 / 9 : aspect === '1:1' ? 1 : aspect === '4:5' ? 4 / 5 : clipAR
  return Math.abs(clipAR - targetAR) > 0.3 ? 'blur' : 'crop'
}

const FALLBACK_DIRECTOR = 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'

export async function direct({ prompt, options, clips, previous, signal, log }) {
  const system = BASE_SYSTEM()
  const user = userMessage({ prompt, options, clips, previous })
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }]
  const playbook = playbookForPrompt(prompt)
  if (playbook) {
    messages.splice(1, 0, { role: 'system', content: `FrameCut playbook (learned editing tips, apply when relevant):\n${playbook}` })
  }
  let content = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    const model = attempt === 0 ? models.director : FALLBACK_DIRECTOR
    log(`Directing with ${model.split('/').pop()} (attempt ${attempt + 1})`)
    content = await chat({ model, messages, maxTokens: 8000, temperature: attempt ? 0 : 0.3, timeoutMs: 180_000, signal })
    try {
      return extractJson(content)
    } catch {
      messages.push({ role: 'assistant', content }, { role: 'user', content: 'That was not valid JSON. Return the same answer again as strictly valid JSON (every string in double quotes), nothing else.' })
    }
  }
  throw new Error('Director failed to produce valid JSON after retries.')
}
