import { clamp, complement, normalizeRanges, totalDuration } from './time'
import type { Range, Thumbnail } from './types'

export const ANALYSIS_SAMPLE_RATE = 16000
const RMS_WINDOW = 0.02

function waitForEvent(target: HTMLMediaElement, event: string, timeout = 8000) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => cleanup(new Error(`Timed out waiting for ${event}`)), timeout)
    const onEvent = () => cleanup()
    const onError = () => cleanup(new Error('This file could not be decoded by your browser.'))
    function cleanup(error?: Error) {
      window.clearTimeout(timer)
      target.removeEventListener(event, onEvent)
      target.removeEventListener('error', onError)
      if (error) reject(error)
      else resolve()
    }
    target.addEventListener(event, onEvent, { once: true })
    target.addEventListener('error', onError, { once: true })
  })
}

export async function probeVideo(url: string) {
  const video = document.createElement('video')
  video.preload = 'metadata'
  video.muted = true
  video.src = url
  await waitForEvent(video, 'loadedmetadata', 15000)
  let duration = video.duration
  // Some recorder-produced WebM files report Infinity until the end has been seeked.
  if (!Number.isFinite(duration)) {
    video.currentTime = 1e7
    await waitForEvent(video, 'durationchange', 8000).catch(() => undefined)
    duration = Number.isFinite(video.duration) ? video.duration : 0
  }
  const result = { duration, width: video.videoWidth || 1920, height: video.videoHeight || 1080 }
  video.removeAttribute('src')
  video.load()
  return result
}

export async function probeImage(url: string) {
  const image = new Image()
  image.src = url
  await image.decode()
  return { width: image.naturalWidth, height: image.naturalHeight, image }
}

function seek(video: HTMLVideoElement, time: number) {
  return new Promise<void>((resolve) => {
    const done = () => {
      window.clearTimeout(timer)
      video.removeEventListener('seeked', done)
      resolve()
    }
    const timer = window.setTimeout(done, 4000)
    video.addEventListener('seeked', done)
    video.currentTime = time
  })
}

/** Samples frames for timeline thumbnails and detects visual scene changes. */
export async function scanFrames(url: string, duration: number, width: number, height: number, onProgress: (done: number, total: number) => void) {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.src = url
  await waitForEvent(video, 'loadeddata', 15000)

  const count = clamp(Math.round(duration / 0.5), 6, 120)
  const interval = duration / count
  const thumbWidth = 192
  const thumbHeight = Math.max(60, Math.round((thumbWidth * height) / width))
  const thumbCanvas = document.createElement('canvas')
  thumbCanvas.width = thumbWidth
  thumbCanvas.height = thumbHeight
  const thumbCtx = thumbCanvas.getContext('2d')!
  const probeCanvas = document.createElement('canvas')
  probeCanvas.width = 48
  probeCanvas.height = 27
  const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true })!

  const thumbnails: Thumbnail[] = []
  const differences: { time: number; value: number }[] = []
  let previous: { luma: Float32Array; histogram: Float32Array } | null = null
  let lumaTotal = 0

  for (let index = 0; index < count; index++) {
    const time = Math.min(Math.max(0, duration - 0.05), (index + 0.5) * interval)
    await seek(video, time)
    thumbCtx.drawImage(video, 0, 0, thumbWidth, thumbHeight)
    thumbnails.push({ time, url: thumbCanvas.toDataURL('image/jpeg', 0.72) })

    probeCtx.drawImage(video, 0, 0, 48, 27)
    const pixels = probeCtx.getImageData(0, 0, 48, 27).data
    const luma = new Float32Array(48 * 27)
    const histogram = new Float32Array(48)
    for (let p = 0, i = 0; p < pixels.length; p += 4, i++) {
      const r = pixels[p]
      const g = pixels[p + 1]
      const b = pixels[p + 2]
      luma[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b
      histogram[r >> 4]++
      histogram[16 + (g >> 4)]++
      histogram[32 + (b >> 4)]++
    }
    let meanLuma = 0
    for (const value of luma) meanLuma += value
    lumaTotal += meanLuma / luma.length

    if (previous) {
      let lumaDiff = 0
      for (let i = 0; i < luma.length; i++) lumaDiff += Math.abs(luma[i] - previous.luma[i])
      let histDiff = 0
      for (let i = 0; i < histogram.length; i++) histDiff += Math.abs(histogram[i] - previous.histogram[i])
      const value = 0.5 * (lumaDiff / luma.length / 255) + 0.5 * (histDiff / (3 * 2 * luma.length))
      differences.push({ time: time - interval / 2, value })
    }
    previous = { luma, histogram }
    onProgress(index + 1, count)
  }

  const values = differences.map((item) => item.value)
  const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)
  const std = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, values.length))
  const threshold = Math.max(0.16, mean + 2 * std)
  const scenes = differences.filter((item) => item.value > threshold).map((item) => item.time)

  video.removeAttribute('src')
  video.load()
  return { thumbnails, scenes, averageLuma: lumaTotal / count / 255 }
}

function mixToMono(buffer: AudioBuffer) {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0).slice()
  const mono = new Float32Array(buffer.length)
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel)
    for (let i = 0; i < data.length; i++) mono[i] += data[i] / buffer.numberOfChannels
  }
  return mono
}

function resample(samples: Float32Array, fromRate: number, toRate: number) {
  if (fromRate === toRate) return samples
  const ratio = fromRate / toRate
  const output = new Float32Array(Math.floor(samples.length / ratio))
  for (let i = 0; i < output.length; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(samples.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j++) sum += samples[j]
    output[i] = sum / Math.max(1, end - start)
  }
  return output
}

interface AudioDecoderConfigLike {
  codec: string
  sampleRate: number
  numberOfChannels: number
  description?: ArrayBuffer
}

interface AudioDataLike {
  numberOfChannels: number
  numberOfFrames: number
  sampleRate: number
  copyTo(destination: Float32Array, options: { planeIndex: number; format: 'f32-planar' }): void
  close(): void
}

interface EncodedAudioChunkLike {
  type: 'key'
  timestamp: number
  duration: number
  data: Uint8Array
}

interface AudioDecoderLike {
  configure(config: AudioDecoderConfigLike): void
  decode(chunk: object): void
  flush(): Promise<void>
  close(): void
}

interface WebCodecsWindow extends Window {
  AudioDecoder?: {
    new (init: { output: (data: AudioDataLike) => void; error: (error: Error) => void }): AudioDecoderLike
    isConfigSupported(config: AudioDecoderConfigLike): Promise<{ supported: boolean; config: AudioDecoderConfigLike }>
  }
  EncodedAudioChunk?: new (init: EncodedAudioChunkLike) => object
}

interface DescriptorLike {
  data?: Uint8Array
  findDescriptor(tag: number): unknown
}

function isDescriptorLike(value: unknown): value is DescriptorLike {
  return typeof value === 'object' && value !== null && 'findDescriptor' in value && typeof value.findDescriptor === 'function'
}

function getAacConfig(sample: import('mp4box').Sample) {
  if (!('boxes' in sample.description) || !Array.isArray(sample.description.boxes)) return null
  const boxes = sample.description.boxes as { type: string; esd?: unknown }[]
  const esds = boxes.find((box) => box.type === 'esds')
  if (!esds || !('esd' in esds) || !isDescriptorLike(esds.esd)) return null
  const decoderConfig = esds.esd.findDescriptor(4)
  if (!isDescriptorLike(decoderConfig)) return null
  const specificInfo = decoderConfig.findDescriptor(5)
  return isDescriptorLike(specificInfo) && specificInfo.data instanceof Uint8Array ? specificInfo.data : null
}

async function decodeMp4Audio(data: ArrayBuffer) {
  const { createFile } = await import('mp4box')
  const mp4 = createFile(true)

  const extraction = await new Promise<{
    track: import('mp4box').Track
    samples: import('mp4box').Sample[]
  } | null>((resolve, reject) => {
    let completed = false
    const finish = (result: { track: import('mp4box').Track; samples: import('mp4box').Sample[] } | null) => {
      if (completed) return
      completed = true
      resolve(result)
    }

    mp4.onError = (_module, message) => {
      if (completed) return
      completed = true
      reject(new Error(message))
    }
    mp4.onReady = (info) => {
      const track = info.audioTracks[0]
      if (!track) {
        finish(null)
        return
      }

      const samples: import('mp4box').Sample[] = []
      mp4.onSamples = (_id, _user, batch) => {
        samples.push(...batch)
        if (samples.length >= track.nb_samples) finish({ track, samples })
      }
      mp4.setExtractionOptions(track.id, null, { nbSamples: 512 })
      mp4.start()
    }

    const input = data.slice(0) as ArrayBuffer & { fileStart: number }
    input.fileStart = 0
    mp4.appendBuffer(input)
    mp4.flush()
  })

  if (!extraction) return null
  const { track, samples } = extraction
  if (!track || !samples.length || !track.codec.startsWith('mp4a.40') || !track.audio) return null
  const AudioDecoder = (window as WebCodecsWindow).AudioDecoder
  const EncodedAudioChunk = (window as WebCodecsWindow).EncodedAudioChunk
  const description = getAacConfig(samples[0])
  if (!AudioDecoder || !EncodedAudioChunk || !description) return null

  const config: AudioDecoderConfigLike = {
    codec: track.codec,
    sampleRate: track.audio.sample_rate,
    numberOfChannels: track.audio.channel_count,
    description: description.slice().buffer,
  }
  const support = await AudioDecoder.isConfigSupported(config)
  if (!support.supported) return null

  const decoded: Float32Array[] = []
  let sampleRate = config.sampleRate
  let decodeError: Error | null = null
  const decoder = new AudioDecoder({
    output: (frame) => {
      try {
        sampleRate = frame.sampleRate
        const channels = Array.from({ length: frame.numberOfChannels }, (_, channel) => {
          const samples = new Float32Array(frame.numberOfFrames)
          frame.copyTo(samples, { planeIndex: channel, format: 'f32-planar' })
          return samples
        })
        const mono = new Float32Array(frame.numberOfFrames)
        for (const channel of channels) {
          for (let index = 0; index < mono.length; index++) mono[index] += channel[index] / channels.length
        }
        decoded.push(mono)
      } catch (error) {
        decodeError = error instanceof Error ? error : new Error(String(error))
      } finally {
        frame.close()
      }
    },
    error: (error) => {
      decodeError = error
    },
  })
  try {
    decoder.configure(support.config)
    for (const sample of samples) {
      if (!sample.data) throw new Error('The MP4 audio sample is empty.')
      const timestamp = Math.round((sample.cts / sample.timescale) * 1_000_000)
      const duration = Math.round((sample.duration / sample.timescale) * 1_000_000)
      decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp, duration, data: sample.data }))
    }
    await decoder.flush()
    if (decodeError) throw decodeError
  } finally {
    decoder.close()
  }

  const length = decoded.reduce((total, chunk) => total + chunk.length, 0)
  const mono = new Float32Array(length)
  let offset = 0
  for (const chunk of decoded) {
    mono.set(chunk, offset)
    offset += chunk.length
  }
  return resample(mono, sampleRate, ANALYSIS_SAMPLE_RATE)
}

/** Decodes supported local audio to 16 kHz mono, or returns null when unavailable. */
export async function decodeAudio(file: File): Promise<Float32Array | null> {
  if (file.size > 1_500_000_000) return null
  const data = await file.arrayBuffer()
  const attempts: (() => Promise<AudioBuffer>)[] = [
    () => new OfflineAudioContext(1, 1, ANALYSIS_SAMPLE_RATE).decodeAudioData(data.slice(0)),
    async () => {
      const context = new AudioContext()
      try {
        return await context.decodeAudioData(data.slice(0))
      } finally {
        void context.close()
      }
    },
  ]
  for (const attempt of attempts) {
    try {
      const buffer = await attempt()
      if (buffer.length < 2) return null
      return resample(mixToMono(buffer), buffer.sampleRate, ANALYSIS_SAMPLE_RATE)
    } catch {
      // Try another built-in decoder before the container-specific fallback.
    }
  }
  if (/\.(mp4|m4v|mov|m4a)$/i.test(file.name)) {
    try {
      return await decodeMp4Audio(data)
    } catch {
      // Unsupported MP4 audio codecs continue through the existing no-audio path.
    }
  }
  return null
}

export function computeRms(samples: Float32Array, sampleRate = ANALYSIS_SAMPLE_RATE, windowSeconds = RMS_WINDOW) {
  const size = Math.max(1, Math.round(sampleRate * windowSeconds))
  const rms = new Float32Array(Math.ceil(samples.length / size))
  for (let w = 0; w < rms.length; w++) {
    let sum = 0
    const start = w * size
    const end = Math.min(samples.length, start + size)
    for (let i = start; i < end; i++) sum += samples[i] * samples[i]
    rms[w] = Math.sqrt(sum / Math.max(1, end - start))
  }
  return rms
}

export function computePeaks(samples: Float32Array, sampleRate = ANALYSIS_SAMPLE_RATE, perSecond = 50) {
  const size = Math.max(1, Math.round(sampleRate / perSecond))
  const peaks = new Float32Array(Math.ceil(samples.length / size))
  let max = 0
  for (let b = 0; b < peaks.length; b++) {
    let peak = 0
    const end = Math.min(samples.length, (b + 1) * size)
    for (let i = b * size; i < end; i++) peak = Math.max(peak, Math.abs(samples[i]))
    peaks[b] = peak
    max = Math.max(max, peak)
  }
  if (max > 0) for (let b = 0; b < peaks.length; b++) peaks[b] = Math.min(1, peaks[b] / (max * 0.92))
  return peaks
}

function percentile(values: Float32Array, p: number) {
  const sorted = Array.from(values).sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))] ?? 0
}

const toDb = (value: number) => 20 * Math.log10(Math.max(value, 1e-6))

export interface LoudnessProfile {
  thresholdDb: number
  speechRms: number
  dynamicRangeDb: number
}

export function loudnessProfile(rms: Float32Array): LoudnessProfile {
  const noiseDb = toDb(percentile(rms, 0.1))
  const speech = percentile(rms, 0.9)
  const speechDb = toDb(speech)
  return { thresholdDb: noiseDb + (speechDb - noiseDb) * 0.3, speechRms: speech, dynamicRangeDb: speechDb - noiseDb }
}

/** Finds pauses: stretches quieter than an adaptive threshold for at least `minSilence` seconds. */
export function detectSilences(rms: Float32Array, minSilence = 0.5, windowSeconds = RMS_WINDOW): Range[] {
  if (rms.length === 0) return []
  const profile = loudnessProfile(rms)
  if (profile.dynamicRangeDb < 10 || profile.speechRms < 0.003) return []
  const smoothed = new Float32Array(rms.length)
  for (let i = 0; i < rms.length; i++) {
    let sum = 0
    let count = 0
    for (let j = Math.max(0, i - 2); j <= Math.min(rms.length - 1, i + 2); j++) {
      sum += rms[j]
      count++
    }
    smoothed[i] = sum / count
  }
  const silences: Range[] = []
  let runStart = -1
  for (let i = 0; i <= smoothed.length; i++) {
    const quiet = i < smoothed.length && toDb(smoothed[i]) < profile.thresholdDb
    if (quiet && runStart < 0) runStart = i
    if (!quiet && runStart >= 0) {
      const start = runStart * windowSeconds
      const end = i * windowSeconds
      if (end - start >= minSilence) silences.push({ start, end })
      runStart = -1
    }
  }
  return silences
}

/** Converts pauses into kept segments, leaving natural padding around speech. */
export function keepSegmentsFromSilences(duration: number, silences: Range[], padding = 0.12) {
  const removed = silences
    .map((silence) => ({ start: silence.start + (silence.start <= 0.01 ? 0 : padding), end: silence.end - (silence.end >= duration - 0.01 ? 0 : padding) }))
    .filter((range) => range.end - range.start > 0.12)
  const kept = complement(removed, duration).filter((range) => range.end - range.start >= 0.25)
  return kept.length ? kept : [{ start: 0, end: duration }]
}

export function speechRatio(duration: number, silences: Range[]) {
  if (duration <= 0) return 0
  return clamp(1 - totalDuration(silences) / duration, 0, 1)
}

export function rangeEnergy(rms: Float32Array, range: Range, windowSeconds = RMS_WINDOW) {
  const start = Math.floor(range.start / windowSeconds)
  const end = Math.min(rms.length, Math.ceil(range.end / windowSeconds))
  let sum = 0
  for (let i = start; i < end; i++) sum += rms[i]
  return sum / Math.max(1, end - start)
}

/** Picks the strongest moments that fit the target length, kept in chronological order. */
export function selectHighlights(units: Range[], rms: Float32Array | null, target: number, scenes: number[]): Range[] {
  const pieces: Range[] = []
  for (const unit of units) {
    const length = unit.end - unit.start
    if (length <= 8) pieces.push(unit)
    else for (let start = unit.start; start < unit.end - 0.5; start += 4) pieces.push({ start, end: Math.min(unit.end, start + 4) })
  }
  if (totalDuration(pieces) <= target) return pieces
  const scored = pieces.map((piece, index) => {
    const energy = rms ? rangeEnergy(rms, piece) : 1
    const visual = scenes.some((scene) => scene >= piece.start && scene <= piece.end) ? 1.08 : 1
    const opening = index === 0 ? 1.15 : 1
    // Without audio, favor an even spread across the video.
    const spread = rms ? 1 : 1 + ((index * 7919) % pieces.length) / pieces.length
    return { piece, score: energy * visual * opening * spread }
  })
  scored.sort((a, b) => b.score - a.score)
  const chosen: Range[] = []
  let total = 0
  for (const { piece } of scored) {
    if (total >= target) break
    const remaining = target - total
    const length = piece.end - piece.start
    chosen.push(length > remaining + 1 ? { start: piece.start, end: piece.start + remaining } : piece)
    total += Math.min(length, remaining + 1)
  }
  return normalizeRanges(chosen, Infinity)
}
