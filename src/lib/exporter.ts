import { totalDuration } from './time'
import type { Range } from './types'

export interface ExportResult {
  blob: Blob
  mimeType: string
  extension: string
}

export interface VideoExportOptions {
  video: HTMLVideoElement
  audioStream: MediaStream | null
  width: number
  height: number
  segments: Range[]
  speed: number
  draw: (ctx: CanvasRenderingContext2D, sourceTime: number, segmentIndex: number, width: number, height: number) => void
  onProgress: (fraction: number) => void
  onPausedChange: (paused: boolean) => void
  signal: AbortSignal
}

export function pickVideoMime(withAudio: boolean) {
  const candidates = withAudio
    ? ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    : ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']
  return candidates.find((type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) ?? ''
}

export function canExportVideo() {
  return typeof MediaRecorder !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype && pickVideoMime(false) !== ''
}

function seekTo(video: HTMLVideoElement, time: number) {
  return new Promise<void>((resolve) => {
    if (Math.abs(video.currentTime - time) < 0.001) return resolve()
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

function whenVisible() {
  return new Promise<void>((resolve) => {
    if (!document.hidden) return resolve()
    const onChange = () => {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', onChange)
      resolve()
    }
    document.addEventListener('visibilitychange', onChange)
  })
}

/**
 * Renders the edit in real time: plays each kept segment through the shared frame
 * renderer into a canvas stream, pausing the recorder across cuts so they join seamlessly.
 */
export async function exportVideo(o: VideoExportOptions): Promise<ExportResult> {
  const { video, segments, speed } = o
  const canvas = document.createElement('canvas')
  canvas.width = o.width
  canvas.height = o.height
  const ctx = canvas.getContext('2d', { alpha: false })!
  const canvasStream = canvas.captureStream(30)
  const audioTracks = o.audioStream?.getAudioTracks() ?? []
  const mimeType = pickVideoMime(audioTracks.length > 0)
  const recorder = new MediaRecorder(new MediaStream([...canvasStream.getVideoTracks(), ...audioTracks]), {
    mimeType,
    videoBitsPerSecond: Math.min(20_000_000, Math.max(2_500_000, Math.round(o.width * o.height * 30 * 0.11))),
    audioBitsPerSecond: 160_000,
  })
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data)
  }
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve()
  })
  const total = Math.max(0.001, totalDuration(segments))
  let completed = 0
  let playing = false
  let hiddenPause = false
  const onVisibility = () => {
    if (!playing || !document.hidden) return
    video.pause()
    if (recorder.state === 'recording') recorder.pause()
    hiddenPause = true
    o.onPausedChange(true)
  }
  document.addEventListener('visibilitychange', onVisibility)
  const originalRate = video.playbackRate
  video.pause()
  video.playbackRate = speed

  try {
    for (let index = 0; index < segments.length && !o.signal.aborted; index++) {
      const segment = segments[index]
      await seekTo(video, segment.start)
      o.draw(ctx, video.currentTime, index, o.width, o.height)
      await whenVisible()
      if (recorder.state === 'inactive') recorder.start(1000)
      else if (recorder.state === 'paused') recorder.resume()
      playing = true
      await video.play()
      await new Promise<void>((resolve) => {
        const tick = async () => {
          if (o.signal.aborted) return resolve()
          if (hiddenPause) {
            await whenVisible()
            hiddenPause = false
            o.onPausedChange(false)
            if (recorder.state === 'paused') recorder.resume()
            await video.play()
          }
          const time = video.currentTime
          if (time >= segment.end - 0.001 || video.ended) return resolve()
          o.draw(ctx, time, index, o.width, o.height)
          o.onProgress(Math.min(1, (completed + time - segment.start) / total))
          requestAnimationFrame(() => void tick())
        }
        requestAnimationFrame(() => void tick())
      })
      playing = false
      video.pause()
      if (recorder.state === 'recording') recorder.pause()
      completed += segment.end - segment.start
    }
  } finally {
    document.removeEventListener('visibilitychange', onVisibility)
    video.pause()
    video.playbackRate = originalRate
  }

  if (recorder.state !== 'inactive') {
    recorder.stop()
    await stopped
  }
  canvasStream.getTracks().forEach((track) => track.stop())
  if (o.signal.aborted) throw new DOMException('Export cancelled', 'AbortError')
  o.onProgress(1)
  const type = mimeType.split(';')[0] || 'video/webm'
  return { blob: new Blob(chunks, { type }), mimeType: type, extension: type.includes('mp4') ? 'mp4' : 'webm' }
}

export function exportImage(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void, type: 'image/png' | 'image/jpeg') {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  draw(canvas.getContext('2d')!)
  return new Promise<ExportResult>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve({ blob, mimeType: type, extension: type === 'image/png' ? 'png' : 'jpg' }) : reject(new Error('Could not encode the image'))), type, 0.92),
  )
}
