import { ANALYSIS_SAMPLE_RATE } from './analysis'
import { formatDuration } from './time'
import type { Word } from './types'

let worker: Worker | null = null
let nextId = 1

interface WorkerMessage {
  type: 'progress' | 'transcribing' | 'result' | 'error'
  id: number
  event?: { status?: string; file?: string; loaded?: number; total?: number }
  chunks?: { text: string; timestamp: [number, number | null] }[]
  message?: string
}

/** Transcribes 16 kHz mono audio with word-level timestamps in a background worker. */
export function transcribeAudio(audio: Float32Array, language: string, task: 'transcribe' | 'translate', onProgress: (detail: string) => void, signal: AbortSignal) {
  if (signal.aborted) return Promise.reject(new DOMException('Transcription cancelled', 'AbortError'))
  worker ??= new Worker(new URL('../workers/whisper.worker.ts', import.meta.url), { type: 'module' })
  const id = nextId++
  const files = new Map<string, { loaded: number; total: number }>()
  const seconds = audio.length / ANALYSIS_SAMPLE_RATE
  onProgress('Preparing the speech model')

  return new Promise<Word[]>((resolve, reject) => {
    const active = worker!
    const cleanup = () => {
      active.removeEventListener('message', onMessage)
      active.removeEventListener('error', onError)
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      active.terminate()
      if (worker === active) worker = null
      reject(new DOMException('Transcription cancelled', 'AbortError'))
    }
    const onError = () => {
      cleanup()
      active.terminate()
      if (worker === active) worker = null
      reject(new Error('The speech model could not start in this browser.'))
    }
    const onMessage = ({ data }: MessageEvent<WorkerMessage>) => {
      if (data.id !== id) return
      if (data.type === 'progress' && data.event) {
        const { status, file, loaded, total } = data.event
        if (status === 'progress' && file && total) {
          files.set(file, { loaded: loaded ?? 0, total })
          let sumLoaded = 0
          let sumTotal = 0
          files.forEach((entry) => {
            sumLoaded += entry.loaded
            sumTotal += entry.total
          })
          onProgress(`Downloading speech model · ${Math.round((sumLoaded / sumTotal) * 100)}% of ${Math.round(sumTotal / 1e6)} MB`)
        } else if (status === 'ready') onProgress('Loading speech model')
      } else if (data.type === 'transcribing') {
        onProgress(`Listening to ${formatDuration(seconds)} of audio`)
      } else if (data.type === 'result') {
        cleanup()
        const words = (data.chunks ?? [])
          .map((chunk) => ({ text: chunk.text.trim(), start: chunk.timestamp[0], end: chunk.timestamp[1] ?? chunk.timestamp[0] + 0.3 }))
          .filter((word) => word.text && Number.isFinite(word.start))
        resolve(words)
      } else if (data.type === 'error') {
        cleanup()
        reject(new Error(/fetch|network|load/i.test(data.message ?? '') ? 'Couldn’t download the speech model. Check your connection and try again.' : (data.message ?? 'Transcription failed')))
      }
    }
    active.addEventListener('message', onMessage)
    active.addEventListener('error', onError)
    signal.addEventListener('abort', onAbort, { once: true })
    const copy = audio.slice()
    active.postMessage({ id, audio: copy, language, task }, [copy.buffer])
  })
}
