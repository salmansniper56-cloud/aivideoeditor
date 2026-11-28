import { clamp } from './time'
import type { FaceTrackPoint } from './types'
import visionLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_internal.js?url'
import visionWasmUrl from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url'

const FACE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite'

function abortError() {
  return new DOMException('Face tracking cancelled', 'AbortError')
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw abortError()
}

function waitForVideo(video: HTMLVideoElement, event: string, signal: AbortSignal) {
  if (signal.aborted) return Promise.reject(abortError())
  if (event === 'loadeddata' && video.readyState >= 2) return Promise.resolve()

  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      window.clearTimeout(timer)
      video.removeEventListener(event, onReady)
      video.removeEventListener('error', onError)
      signal.removeEventListener('abort', onAbort)
    }
    const finish = (error?: Error) => {
      cleanup()
      if (error) reject(error)
      else resolve()
    }
    const onReady = () => finish()
    const onError = () => finish(new Error('This video could not be decoded for face tracking.'))
    const onAbort = () => finish(abortError())
    const timer = window.setTimeout(() => finish(new Error(`Timed out while loading video ${event}.`)), 15000)
    video.addEventListener(event, onReady, { once: true })
    video.addEventListener('error', onError, { once: true })
    signal.addEventListener('abort', onAbort, { once: true })
    if (event === 'loadeddata' && video.readyState >= 2) finish()
  })
}

function seek(video: HTMLVideoElement, time: number, signal: AbortSignal) {
  throwIfAborted(signal)
  if (Math.abs(video.currentTime - time) < 0.001) return Promise.resolve()
  const pending = waitForVideo(video, 'seeked', signal)
  video.currentTime = time
  return pending
}

function chooseFace(
  detections: { boundingBox?: { originX: number; width: number; height: number }; categories: { score?: number }[] }[],
  previousX: number | null,
  width: number,
): number | null {
  const faces = detections
    .map((detection) => {
      const box = detection.boundingBox
      if (!box || box.width <= 0 || box.height <= 0) return null
      const centerX = clamp((box.originX + box.width / 2) / width, 0, 1)
      const area = (box.width * box.height) / (width * width)
      const confidence = detection.categories[0]?.score ?? 1
      const distancePenalty = previousX === null ? 1 : 1 + Math.abs(centerX - previousX) * 3
      return { centerX, score: (area * confidence) / distancePenalty }
    })
    .filter((face): face is { centerX: number; score: number } => face !== null)
    .sort((a, b) => b.score - a.score)
  return faces[0]?.centerX ?? null
}

/** Samples a local video with MediaPipe and tracks the dominant face horizontally. */
export async function trackFaces(
  url: string,
  duration: number,
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void,
  onStatus: (detail: string) => void,
): Promise<FaceTrackPoint[]> {
  const { FaceDetector } = await import('@mediapipe/tasks-vision')
  throwIfAborted(signal)
  onStatus('Downloading the on-device face model')
  const response = await fetch(FACE_MODEL_URL, { signal })
  if (!response.ok) throw new Error(`Couldn’t download the face model (${response.status}). Check your connection and try again.`)
  const model = new Uint8Array(await response.arrayBuffer())
  throwIfAborted(signal)
  const detector = await FaceDetector.createFromOptions({ wasmLoaderPath: visionLoaderUrl, wasmBinaryPath: visionWasmUrl }, {
    baseOptions: { modelAssetBuffer: model, delegate: 'CPU' },
    runningMode: 'VIDEO',
    minDetectionConfidence: 0.35,
  })

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.src = url
  const canvas = document.createElement('canvas')
  const width = Math.min(640, Math.max(320, video.videoWidth))
  canvas.width = width
  canvas.height = 1
  const context = canvas.getContext('2d')
  if (!context) {
    detector.close()
    throw new Error('Couldn’t initialize the face-tracking canvas.')
  }

  const points: FaceTrackPoint[] = []
  let previousX: number | null = null
  try {
    await waitForVideo(video, 'loadeddata', signal)
    canvas.height = Math.max(1, Math.round((width * video.videoHeight) / video.videoWidth))
    const frameCount = Math.min(240, Math.max(8, Math.ceil(duration * 2)))
    const interval = duration / frameCount
    for (let index = 0; index < frameCount; index++) {
      throwIfAborted(signal)
      const time = Math.min(Math.max(0, duration - 0.05), (index + 0.5) * interval)
      await seek(video, time, signal)
      context.drawImage(video, 0, 0, width, canvas.height)
      const result = detector.detectForVideo(canvas, Math.round(time * 1000))
      const centerX = chooseFace(result.detections, previousX, width)
      if (centerX !== null) {
        const smoothedX: number = previousX === null ? centerX : previousX * 0.65 + centerX * 0.35
        points.push({ time, centerX: smoothedX })
        previousX = smoothedX
      }
      onProgress(index + 1, frameCount)
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
    }
    return points
  } finally {
    detector.close()
    video.removeAttribute('src')
    video.load()
  }
}

/** Converts tracked source-frame positions to the crop offset expected by the renderer. */
export function faceFocusXAt(track: FaceTrackPoint[], time: number, sourceWidth: number, sourceHeight: number, targetRatio: number) {
  if (!track.length) return 0
  let centerX: number
  const rightIndex = track.findIndex((point) => point.time >= time)
  if (rightIndex === 0) centerX = track[0].centerX
  else if (rightIndex < 0) centerX = track[track.length - 1].centerX
  else {
    const left = track[rightIndex - 1]
    const right = track[rightIndex]
    const fraction = (time - left.time) / Math.max(0.001, right.time - left.time)
    centerX = left.centerX + (right.centerX - left.centerX) * fraction
  }
  const cropWidth = Math.min(sourceWidth, sourceHeight * targetRatio)
  const maxX = sourceWidth - cropWidth
  if (maxX <= 0.5) return 0
  const left = clamp(centerX * sourceWidth - cropWidth / 2, 0, maxX)
  return clamp((left - maxX / 2) / (maxX / 2), -1, 1)
}
