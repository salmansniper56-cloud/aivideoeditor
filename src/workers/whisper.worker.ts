// Speech recognition runs entirely in this worker. The model is downloaded once
// from Hugging Face and cached by the browser; audio never leaves the device.
// The fully bundled browser build; the `.web` builds expect a bundler to resolve onnxruntime-web.
const TRANSFORMERS_URL: string = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js'
const MODEL_ID = 'onnx-community/whisper-base_timestamped'

interface TranscribeRequest {
  id: number
  audio: Float32Array
  language: string
  task: 'transcribe' | 'translate'
}

interface AsrOutput {
  text: string
  chunks?: { text: string; timestamp: [number, number | null] }[]
}

type AsrPipeline = (audio: Float32Array, options: Record<string, unknown>) => Promise<AsrOutput>

const scope = self as unknown as {
  postMessage(message: unknown): void
  onmessage: ((event: MessageEvent<TranscribeRequest>) => void) | null
}

let activeId = 0
let loader: Promise<AsrPipeline> | null = null

function load() {
  loader ??= (async () => {
    const { pipeline, env } = await import(/* @vite-ignore */ TRANSFORMERS_URL)
    env.allowLocalModels = false
    return (await pipeline('automatic-speech-recognition', MODEL_ID, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: (event: Record<string, unknown>) => scope.postMessage({ type: 'progress', id: activeId, event }),
    })) as AsrPipeline
  })().catch((error: unknown) => {
    loader = null
    throw error
  })
  return loader
}

scope.onmessage = async ({ data }) => {
  activeId = data.id
  try {
    const asr = await load()
    scope.postMessage({ type: 'transcribing', id: data.id })
    const output = await asr(data.audio, { language: data.language, task: data.task, return_timestamps: 'word', chunk_length_s: 30 })
    scope.postMessage({ type: 'result', id: data.id, chunks: output.chunks ?? [] })
  } catch (error) {
    scope.postMessage({ type: 'error', id: data.id, message: error instanceof Error ? error.message : String(error) })
  }
}
