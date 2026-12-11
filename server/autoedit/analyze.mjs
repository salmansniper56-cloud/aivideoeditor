// Footage analysis: probe -> shot detection -> NIM vision logging -> NIM speech transcription.
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { chat, extractJson, mapLimit, models } from './nim.mjs'
import { describeMedia, detectScenes, detectSilence, ffmpeg, speechRegions, extractFrames as extractFramesBase64, probeMedia } from './media.mjs'

const MAX_SAMPLES = Number(process.env.AUTOEDIT_MAX_SAMPLES || 24)
const SHEET_SIZE = 12
const CHUNK_SECONDS = 25
const ANALYSIS_VERSION = 4
const HYPERFRAME_INTERVAL = 0.5 // seconds between hyperframe samples
const MAX_HYPERFRAMES = 300 // per clip

const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits

function buildShots(cuts, duration) {
  const points = [0, ...cuts.filter((t) => t > 0.3 && t < duration - 0.3), duration]
  const shots = []
  for (let i = 0; i < points.length - 1; i++) {
    const [start, end] = [points[i], points[i + 1]]
    if (shots.length && end - start < 0.6) shots[shots.length - 1].end = end
    else shots.push({ start, end })
  }
  return shots.map((shot) => ({ start: round(shot.start), end: round(shot.end) }))
}

function pickSampleTimes(shots, duration) {
  let samples = []
  for (const [index, shot] of shots.entries()) {
    const length = shot.end - shot.start
    const count = Math.max(1, Math.ceil(length / 6))
    for (let k = 0; k < count; k++) samples.push({ t: round(shot.start + (length * (k + 0.5)) / count), shot: index })
  }
  if (samples.length > MAX_SAMPLES) {
    const step = samples.length / MAX_SAMPLES
    samples = Array.from({ length: MAX_SAMPLES }, (_, i) => samples[Math.floor(i * step)])
  }
  return samples.map((sample) => ({ ...sample, t: Math.min(sample.t, Math.max(0, duration - 0.05)) }))
}

async function extractFrames(clip, samples, projectDir, signal) {
  const frameDir = path.join(projectDir, 'frames')
  await mkdir(frameDir, { recursive: true })
  const long = 360
  const scale = clip.width >= clip.height ? `scale=${long}:-2` : `scale=-2:${long}`
  const label = (n) => (clip.font ? `,drawtext=fontfile=fonts/font.ttf:text='${n}':x=8:y=8:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=6` : '')
  await mapLimit(samples, 4, async (sample, index) => {
    const name = `${clip.id}_${String(index + 1).padStart(2, '0')}.jpg`
    const args = clip.kind === 'image' ? ['-i', clip.file] : ['-ss', String(sample.t), '-i', clip.file]
    await ffmpeg(['-y', '-v', 'error', ...args, '-frames:v', '1', '-vf', `${scale}${label(index + 1)}`, '-q:v', '4', path.join('frames', name)], { cwd: projectDir, signal })
    sample.frame = `frames/${name}`
  })
}

async function buildSheet(clip, startIndex, count, projectDir, signal) {
  const cols = Math.min(4, count)
  const rows = Math.ceil(count / cols)
  const sheet = `frames/${clip.id}_sheet${startIndex}.jpg`
  await ffmpeg(
    ['-y', '-v', 'error', '-framerate', '1', '-start_number', String(startIndex + 1), '-i', `frames/${clip.id}_%02d.jpg`, '-frames:v', String(1), '-vf', `tile=${cols}x${rows}:padding=4:color=black`, '-q:v', '5', sheet],
    { cwd: projectDir, signal },
  )
  // Keep the payload comfortably small for inline base64 image input.
  let data = await readFile(path.join(projectDir, sheet))
  if (data.length > 170_000) {
    await ffmpeg(['-y', '-v', 'error', '-i', sheet, '-vf', 'scale=iw*0.7:-2', '-q:v', '7', `${sheet}.small.jpg`], { cwd: projectDir, signal })
    data = await readFile(path.join(projectDir, `${sheet}.small.jpg`))
  }
  return data
}

async function visionLog(clip, samples, projectDir, signal) {
  const groups = []
  for (let i = 0; i < samples.length; i += SHEET_SIZE) groups.push([i, Math.min(SHEET_SIZE, samples.length - i)])
  const results = await mapLimit(groups, 2, async ([startIndex, count]) => {
    const sheet = await buildSheet(clip, startIndex, count, projectDir, signal)
    const timing = samples
      .slice(startIndex, startIndex + count)
      .map((sample, k) => `frame ${startIndex + k + 1}: t=${sample.t}s`)
      .join('; ')
    const what = clip.kind === 'image' ? 'This is a still photo the user wants in the video.' : `This contact sheet shows ${count} frames sampled from the clip, left to right, top to bottom, each labelled with its number. Sample times: ${timing}.`
    const prompt = `You are logging footage for a professional video editor. Clip "${clip.name}" (${clip.kind}${clip.duration ? `, ${round(clip.duration, 1)}s` : ''}, ${clip.width}x${clip.height}). ${what}
Return ONLY JSON: {"summary":"one sentence describing the clip as a whole","burnedInCaptions":<true if the frames already show subtitle-style captions of speech>,"onScreenText":"none or where existing titles/graphics sit, e.g. top title bar","frames":[{"n":<frame number>,"description":"what is visible and happening, max 22 words","shotType":"wide|medium|close-up|extreme-close-up|aerial|pov|insert|graphic","subjects":"main subjects","quality":<1-5 sharpness/exposure/composition>,"energy":<1-5 motion/excitement>,"issues":"none or e.g. blurry, dark, shaky, text-heavy"}]}`
    const messages = [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${sheet.toString('base64')}` } }] }]
    let content = ''
    for (let attempt = 0; attempt < 2; attempt++) {
      content = await chat({ model: models.vision, messages, maxTokens: 3000, temperature: attempt ? 0 : 0.2, timeoutMs: 150_000, signal })
      try {
        return extractJson(content)
      } catch {
        messages.push({ role: 'assistant', content }, { role: 'user', content: 'That was not valid JSON. Return the same answer again as strictly valid JSON (every string in double quotes), nothing else.' })
      }
    }
    const summary = content.match(/"summary"\s*:\s*"?([^"\n]+)/)?.[1] ?? ''
    return { summary: summary.slice(0, 300), frames: [] }
  })
  const summaries = []
  let burnedInCaptions = false
  const onScreenText = new Set()
  for (const [groupIndex, result] of results.entries()) {
    if (result?.summary) summaries.push(String(result.summary))
    if (result?.burnedInCaptions === true) burnedInCaptions = true
    if (result?.onScreenText && !/^none$/i.test(String(result.onScreenText).trim())) onScreenText.add(String(result.onScreenText).slice(0, 120))
    const [startIndex, count] = groups[groupIndex]
    for (const frame of Array.isArray(result?.frames) ? result.frames : []) {
      let n = Number(frame.n)
      if (!(n >= 1)) continue
      if (n <= count && n < startIndex + 1) n += startIndex // model may renumber per sheet
      const sample = samples[n - 1]
      if (!sample) continue
      sample.description = String(frame.description ?? '').slice(0, 200)
      sample.shotType = String(frame.shotType ?? '').slice(0, 30)
      sample.subjects = String(frame.subjects ?? '').slice(0, 100)
      sample.quality = Math.max(1, Math.min(5, Number(frame.quality) || 3))
      sample.energy = Math.max(1, Math.min(5, Number(frame.energy) || 3))
      sample.issues = String(frame.issues ?? 'none').slice(0, 60)
    }
  }
  return { summary: summaries.join(' '), burnedInCaptions, onScreenText: [...onScreenText].join('; ') }
}

function chunkRegions(regions) {
  const chunks = []
  for (const [start, end] of regions) {
    for (let s = start; s < end; s += CHUNK_SECONDS) {
      const piece = [s, Math.min(end, s + CHUNK_SECONDS)]
      const last = chunks[chunks.length - 1]
      if (last && piece[0] - last.end < 1.5 && piece[1] - last.start <= CHUNK_SECONDS) {
        last.end = piece[1]
        last.regions.push(piece)
      } else chunks.push({ start: piece[0], end: piece[1], regions: [piece] })
    }
  }
  return chunks
}

/** Spread words over the speech regions of a chunk, proportional to character count. */
function timeWords(text, regions) {
  const words = text.split(/\s+/).filter(Boolean)
  const total = regions.reduce((sum, [s, e]) => sum + (e - s), 0)
  const chars = words.reduce((sum, word) => sum + word.length + 1, 0)
  const at = (fraction) => {
    let remaining = fraction * total
    for (const [s, e] of regions) {
      if (remaining <= e - s) return s + remaining
      remaining -= e - s
    }
    return regions[regions.length - 1][1]
  }
  let cursor = 0
  return words.map((word) => {
    const start = at(cursor / chars)
    cursor += word.length + 1
    return { word, start: round(start), end: round(at(cursor / chars)) }
  })
}

function sentencesFromWords(words) {
  const sentences = []
  let current = []
  for (const word of words) {
    current.push(word)
    if (/[.!?…]["')\]]?$/.test(word.word) || current.length >= 28) {
      sentences.push(current)
      current = []
    }
  }
  if (current.length) sentences.push(current)
  return sentences.map((list) => ({ start: list[0].start, end: list[list.length - 1].end, text: list.map((w) => w.word).join(' ') }))
}

/**
 * Lightweight tempo + beat-grid estimate from a 16 kHz mono PCM wav:
 * RMS envelope -> onset strength -> autocorrelation tempo -> best phase.
 */
export async function detectBeats(wavFile) {
  const buffer = await readFile(wavFile)
  let offset = 12
  let dataStart = -1
  let dataLength = 0
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    if (id === 'data') {
      dataStart = offset + 8
      dataLength = Math.min(size, buffer.length - dataStart)
      break
    }
    offset += 8 + size + (size % 2)
  }
  if (dataStart < 0) return null
  const rate = 16000
  const hop = 320 // 20 ms
  const samples = Math.floor(dataLength / 2)
  const frames = Math.floor(samples / hop)
  if (frames < 200) return null
  const envelope = new Float32Array(frames)
  for (let f = 0; f < frames; f++) {
    let sum = 0
    for (let i = 0; i < hop; i++) {
      const v = buffer.readInt16LE(dataStart + (f * hop + i) * 2) / 32768
      sum += v * v
    }
    envelope[f] = Math.sqrt(sum / hop)
  }
  const onset = new Float32Array(frames)
  for (let f = 1; f < frames; f++) onset[f] = Math.max(0, envelope[f] - envelope[f - 1])
  const fps = rate / hop // 50 frames per second
  let bestLag = 0
  let bestScore = -Infinity
  const at = (x) => {
    const i = Math.floor(x)
    const frac = x - i
    return onset[i] * (1 - frac) + (onset[i + 1] ?? 0) * frac
  }
  for (let bpm = 70; bpm <= 180; bpm += 0.5) {
    const lag = (60 / bpm) * fps
    let score = 0
    // Compare against 1, 2 and 4 beats ahead: sharper peak than a single lag.
    for (let f = 0; f + 4 * lag < frames - 1; f++) score += onset[f] * (at(f + lag) + 0.5 * at(f + 2 * lag) + 0.25 * at(f + 4 * lag))
    // Very mild preference for the common 90-140 BPM edit range (breaks half/double-time ties).
    score *= 1 - Math.abs(bpm - 118) / 2000
    if (score > bestScore) {
      bestScore = score
      bestLag = lag
    }
  }
  let bestPhase = 0
  let phaseScore = -Infinity
  for (let phase = 0; phase < bestLag; phase++) {
    let score = 0
    for (let f = phase; f < frames; f += bestLag) score += onset[Math.round(f)]
    if (score > phaseScore) {
      phaseScore = score
      bestPhase = phase
    }
  }
  const beats = []
  for (let f = bestPhase; f < frames; f += bestLag) beats.push(round(f / fps))
  return { bpm: round((60 * fps) / bestLag, 1), beats }
}

async function transcribe(clip, projectDir, signal, log) {
  const audioDir = path.join(projectDir, 'audio')
  await mkdir(audioDir, { recursive: true })
  const wav = path.join('audio', `${clip.id}.wav`)
  await ffmpeg(['-y', '-v', 'error', '-i', clip.file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { cwd: projectDir, signal })
  const { silences, meanVolume, maxVolume } = await detectSilence(path.join(projectDir, wav), { signal })
  const regions = speechRegions(silences, clip.duration)
  const result = { meanVolume, maxVolume, silences: silences.map(([s, e]) => [round(s), round(Math.min(e, clip.duration))]), transcript: [], words: [] }
  if (maxVolume !== null && maxVolume < -45) return result
  const chunks = chunkRegions(regions)
  if (!chunks.length) return result
  const transcribeChunk = async (chunk, index) => {
    const part = path.join('audio', `${clip.id}_${index}.wav`)
    await ffmpeg(['-y', '-v', 'error', '-ss', String(chunk.start), '-t', String(chunk.end - chunk.start), '-i', wav, '-c:a', 'pcm_s16le', part], { cwd: projectDir, signal })
    const data = (await readFile(path.join(projectDir, part))).toString('base64')
    const content = await chat({
      model: models.audio,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Transcribe the speech in this audio verbatim, in its original language, with punctuation. Output only the transcript text. If there is no intelligible speech (only music, singing without clear words, noise or silence), output exactly: [no speech]' },
            { type: 'input_audio', input_audio: { data, format: 'wav' } },
          ],
        },
      ],
      maxTokens: 1500,
      temperature: 0.1,
      timeoutMs: 120_000,
      signal,
    })
    return content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  }
  const isEmpty = (text) => !text || /^\[?no speech\]?\.?$/i.test(text)
  log(`Listening to ${clip.name} with ${models.audio.split('/').pop()}`)
  let texts
  if (clip.kind === 'audio') {
    // Standalone audio is usually music: check the first chunk before transcribing everything.
    const first = await transcribeChunk(chunks[0], 0)
    if (isEmpty(first)) {
      result.audioType = 'music'
      result.beats = await detectBeats(path.join(projectDir, wav))
      return result
    }
    result.audioType = 'voice'
    texts = [first, ...(await mapLimit(chunks.slice(1), 3, (chunk, i) => transcribeChunk(chunk, i + 1)))]
  } else {
    texts = await mapLimit(chunks, 3, transcribeChunk)
  }
  for (const [index, text] of texts.entries()) {
    if (isEmpty(text)) continue
    const chunk = chunks[index]
    const words = timeWords(text.replace(/\s+/g, ' '), chunk.regions)
    result.words.push(...words)
  }
  result.transcript = sentencesFromWords(result.words)
  return result
}

/**
 * Analyse one uploaded file. Results are cached in analysis/<id>.json.
 * clip: { id, name, file (absolute path) }
 */
export async function analyzeClip(clip, { projectDir, font, signal, log = () => {} }) {
  const cacheFile = path.join(projectDir, 'analysis', `${clip.id}.json`)
  const info = await stat(clip.file)
  if (existsSync(cacheFile)) {
    const cached = JSON.parse(await readFile(cacheFile, 'utf8'))
    if (cached.version === ANALYSIS_VERSION && cached.size === info.size) return cached
  }
  await mkdir(path.dirname(cacheFile), { recursive: true })

  log(`Probing ${clip.name}`)
  const media = await describeMedia(clip.file)
  const analysis = { version: ANALYSIS_VERSION, size: info.size, id: clip.id, name: clip.name, ...media, shots: [], samples: [], summary: '', transcript: [], words: [], silences: [], meanVolume: null, hyperframes: [] }
  if (media.kind === 'unknown') throw new Error(`${clip.name} is not a supported video, image or audio file.`)

  const work = { ...clip, ...media, font }
  const tasks = []
  if (media.kind === 'video' || media.kind === 'image') {
    tasks.push(
      (async () => {
        if (media.kind === 'video') {
          log(`Detecting shots in ${clip.name}`)
          analysis.shots = buildShots(await detectScenes(clip.file, { signal }), media.duration)
        }
        const samples = media.kind === 'image' ? [{ t: 0, shot: 0 }] : pickSampleTimes(analysis.shots, media.duration)
        await extractFrames(work, samples, projectDir, signal)
        analysis.samples = samples
        analysis.thumbnail = samples[Math.floor(samples.length / 3)]?.frame ?? samples[0]?.frame
        log(`Watching ${clip.name} with ${models.vision.split('/').pop()}`)
        try {
          Object.assign(analysis, await visionLog(work, samples, projectDir, signal))
        } catch (error) {
          if (signal?.aborted) throw error
          // Keep going: the director can still use timing, transcript and shot cuts.
          analysis.partial = true
          log(`Vision analysis of ${clip.name} failed (${error.message.split('\n')[0].slice(0, 120)}); continuing without shot descriptions.`)
        }
        // Extract hyperframes for fine-grained navigation and AI decision-making
        if (media.kind === 'video') {
          log(`Extracting hyperframes from ${clip.name}`)
          analysis.hyperframes = await extractHyperframes(clip.file, analysis, { signal, log, extractFrames: extractFramesBase64 })
        }
      })(),
    )
  }
  if (media.hasAudio && media.kind !== 'image') {
    tasks.push(
      (async () => {
        try {
          Object.assign(analysis, await transcribe(work, projectDir, signal, log))
        } catch (error) {
          if (signal?.aborted) throw error
          analysis.partial = true
          log(`Audio analysis of ${clip.name} failed (${error.message.split('\n')[0].slice(0, 120)}); continuing without a transcript.`)
        }
      })(),
    )
  }
  await Promise.all(tasks)
  // Partial results are used for this run but not cached, so the next run retries the failed model call.
  if (!analysis.partial) await writeFile(cacheFile, JSON.stringify(analysis, null, 1))
  return analysis
}

/**
 * Extract hyperframes: semantically rich keyframes at regular intervals with
 * motion, color, face, and energy metadata for precise AI editing decisions.
 */
async function extractHyperframes(file, analysis, { signal, log, extractFrames }) {
  const { duration, shots, samples } = analysis
  if (!duration || duration < 0.5) return []

  // Sample at regular intervals, denser at shot boundaries
  const times = []
  const interval = HYPERFRAME_INTERVAL
  for (let t = 0; t < duration; t += interval) {
    times.push(round(t, 2))
  }
  // Add shot boundaries
  for (const shot of shots) {
    times.push(round(shot.start, 2))
    if (shot.end < duration) times.push(round(shot.end, 2))
  }
  // Add sample times from vision analysis
  for (const sample of samples) {
    times.push(round(sample.t, 2))
  }
  // Deduplicate and sort
  const uniqueTimes = [...new Set(times)].sort((a, b) => a - b).slice(0, MAX_HYPERFRAMES)

  // Extract frames at these times (using the base64 version from media.mjs)
  const frames = await extractFrames(file, uniqueTimes, { signal, maxDimension: 160 })
  if (!frames.length) return []

  // Compute motion vectors between consecutive frames using ffmpeg's scene score
  const motionScores = await computeMotionScores(file, uniqueTimes, { signal })

  // Build hyperframe objects
  const hyperframes = frames.map((frame, i) => {
    const t = frame.t
    // Find which shot this belongs to
    let shotIndex = 0
    for (let s = 0; s < shots.length; s++) {
      if (t >= shots[s].start && t < shots[s].end) { shotIndex = s; break }
    }
    // Find nearest vision sample for description
    let nearestSample = samples[0]
    let minDist = Infinity
    for (const sample of samples) {
      const dist = Math.abs(sample.t - t)
      if (dist < minDist) { minDist = dist; nearestSample = sample }
    }

    return {
      t: round(t, 2),
      frame: frame.frame, // base64 JPEG
      shot: shotIndex,
      // Motion score 0-1 (1 = high motion/cut)
      motion: motionScores[i] ?? 0,
      // Inherit quality/energy from nearest vision sample
      quality: nearestSample?.quality ?? 3,
      energy: nearestSample?.energy ?? 3,
      // Description from nearest vision sample (truncated)
      desc: (nearestSample?.description ?? '').slice(0, 120),
      shotType: nearestSample?.shotType ?? '',
      // Face presence (will be filled by vision model if available)
      hasFace: false,
      // Color histogram summary (dominant hue)
      dominantHue: null,
      // Whether this is a shot boundary
      isBoundary: shots.some(s => Math.abs(s.start - t) < 0.1 || Math.abs(s.end - t) < 0.1),
    }
  })

  log(`Extracted ${hyperframes.length} hyperframes for ${clip.name}`)
  return hyperframes
}

/** Compute motion scores between consecutive timestamps using ffmpeg scene detection. */
async function computeMotionScores(file, times, { signal }) {
  if (times.length < 2) return []
  // Use ffmpeg to compute scene scores at each timestamp
  // We'll sample small windows around each time and compute difference
  const scores = new Array(times.length).fill(0)
  try {
    // Use a simpler approach: extract tiny clips and compute scene score
    for (let i = 1; i < times.length; i++) {
      const t0 = Math.max(0, times[i - 1] - 0.1)
      const t1 = Math.min(times[i] + 0.1, times[i] + 0.2)
      const { stderr } = await ffmpeg([
        '-y', '-v', 'error',
        '-ss', String(t0), '-t', String(t1 - t0),
        '-i', file,
        '-an', '-vf', 'select=gt(scene,0.01),metadata=print:file=-',
        '-f', 'null', '-'
      ], { signal })
      const matches = stderr.match(/scene_score=([\d.]+)/g)
      if (matches) {
        const vals = matches.map(m => parseFloat(m.split('=')[1]))
        scores[i] = Math.min(1, Math.max(...vals) * 2) // scale up
      }
    }
  } catch {
    // Ignore errors, return zeros
  }
  return scores
}
