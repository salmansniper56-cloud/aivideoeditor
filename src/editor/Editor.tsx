import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon, type IconName } from '../components/Icon'
import { executeIntent, initialEditState, suggestionChips, type CursorTarget, type StepReporter } from '../lib/agent'
import { computePeaks, computeRms, decodeAudio, detectSilences, loudnessProfile, probeImage, probeVideo, scanFrames, speechRatio } from '../lib/analysis'
import { applyAudioSettings, createAudioGraph, type AudioGraph } from '../lib/audioGraph'
import { buildGroups, captionFrameAt, replaceGroupText, type CaptionGroup } from '../lib/captions'
import { exportImage, exportVideo, type ExportResult } from '../lib/exporter'
import { faceFocusXAt } from '../lib/faceTracking'
import { planIntent } from '../lib/aiPlanner'
import { askAgent, editorContext, intentHasEdits, type AgentTurn } from '../lib/editorAgent'
import { buildGrade, neutralAdjustments } from '../lib/looks'
import { isEmptyIntent, type Intent } from '../lib/planner'
import { aspectRatioOf, drawFrame, outputSize, type FrameOptions, type TitleFrame } from '../lib/renderer'
import { clamp, formatBytes, formatDuration, formatSeconds, outputToSource, segmentIndexAt, sourceToOutput, totalDuration } from '../lib/time'
import { createTimeStore } from '../lib/timeStore'
import { transcribeAudio } from '../lib/transcriber'
import type { AgentStep, Analysis, ChatMessage, EditorTab, EditState, MediaInfo, Quality, Thumbnail, Transcript } from '../lib/types'
import AgentPanel from './AgentPanel'
import ExportDialog from './ExportDialog'
import PreviewStage, { Transport } from './PreviewStage'
import SidePanel, { LookStrip } from './SidePanel'
import Timeline from './Timeline'

type AgentMessage = Extract<ChatMessage, { role: 'agent' }>

let counter = 0
const uid = () => `id-${Date.now().toString(36)}-${(counter++).toString(36)}`

const TABS: { id: EditorTab; label: string; imageLabel?: string; icon: IconName; videoOnly?: boolean }[] = [
  { id: 'edit', label: 'Edit', icon: 'scissors' },
  { id: 'captions', label: 'Captions', imageLabel: 'Text', icon: 'captions' },
  { id: 'color', label: 'Color', icon: 'palette' },
  { id: 'audio', label: 'Audio', icon: 'audioLines', videoOnly: true },
  { id: 'structure', label: 'Structure', icon: 'rows', videoOnly: true },
]

function emptyAnalysis(thumbnails: Thumbnail[] = [], scenes: number[] = [], averageLuma = 0.5): Analysis {
  return { thumbnails, scenes, hasAudio: false, audio: null, rms: null, rmsWindow: 0.02, peaks: null, peaksPerSecond: 50, silences: [], speechRatio: 0, speechRms: 0, averageLuma }
}

function sampleImage(image: HTMLImageElement) {
  const width = 320
  const height = Math.max(1, Math.round((width * image.naturalHeight) / image.naturalWidth))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(image, 0, 0, width, height)
  const data = ctx.getImageData(0, 0, width, height).data
  let sum = 0
  for (let i = 0; i < data.length; i += 16) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
  return { thumb: canvas.toDataURL('image/jpeg', 0.8), luma: sum / (data.length / 16) / 255 }
}

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = reject
    image.src = url
  })
}

function analysisSummary(info: MediaInfo, analysis: Analysis) {
  if (info.kind === 'image') return `Your ${info.width}×${info.height} photo is ready. Describe a look, a crop or a title — or start with a suggestion.`
  const facts = [analysis.scenes.length ? `${analysis.scenes.length + 1} scenes` : 'one continuous scene']
  if (analysis.hasAudio) {
    facts.push(analysis.silences.length ? `${analysis.silences.length} pauses totalling ${formatSeconds(totalDuration(analysis.silences))}` : 'no long pauses')
    facts.push(`speech or sound in ${Math.round(analysis.speechRatio * 100)}% of the clip`)
  } else facts.push('no audio track')
  return `I scanned your ${formatDuration(info.duration)} video (${info.width}×${info.height}): ${facts.join(', ')}. Tell me what to make, or start with a suggestion.`
}

interface EditorProps {
  file: File
  initialPrompt: string
  onExit: () => void
  onReplace: (file: File) => void
}

export default function Editor({ file, initialPrompt, onExit, onReplace }: EditorProps) {
  const [media, setMedia] = useState<MediaInfo | null>(null)
  const [loadError, setLoadError] = useState('')
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const [transcript, setTranscript] = useState<Transcript | null>(null)
  const [history, setHistory] = useState<{ stack: EditState[]; index: number }>({ stack: [], index: 0 })
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [working, setWorking] = useState(false)
  const [cursor, setCursor] = useState<{ target: CursorTarget; key: number } | null>(null)
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null)
  const [tab, setTab] = useState<EditorTab>('edit')
  const [selected, setSelected] = useState<number | null>(null)
  const [quality, setQuality] = useState<Quality>('hd')
  const [language, setLanguage] = useState('en')
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [previewMuted, setPreviewMuted] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [source, setSource] = useState<HTMLVideoElement | HTMLImageElement | null>(null)
  const [lookImage, setLookImage] = useState<HTMLImageElement | null>(null)

  const timeStore = useMemo(() => createTimeStore(), [])
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const graphRef = useRef<AudioGraph | null>(null)
  const analysisPromise = useRef<Promise<Analysis> | null>(null)
  const workspaceRef = useRef<HTMLDivElement>(null)
  const coalesceRef = useRef<{ key?: string; at: number }>({ at: 0 })
  const workingRef = useRef(false)
  // What was said in the editor chat, so the agent remembers the conversation.
  const chatHistory = useRef<AgentTurn[]>([])
  const actionController = useRef<AbortController | null>(null)
  const exportingRef = useRef(false)
  const edit = history.stack[history.index] as EditState | undefined
  const isVideo = media?.kind === 'video'
  const normalizeGain = useMemo(() => (analysis?.speechRms ? clamp(0.22 / analysis.speechRms, 0.5, 4) : 1), [analysis])

  // Latest values for long-running async work (agent runs, exports, playback loops).
  const live = useRef({ media, analysis, transcript, edit, language, loop, previewMuted, normalizeGain })
  live.current = { media, analysis, transcript, edit, language, loop, previewMuted, normalizeGain }

  const apply = useCallback((produce: (current: EditState) => EditState, coalesce?: string) => {
    const now = Date.now()
    const merge = !!coalesce && coalesceRef.current.key === coalesce && now - coalesceRef.current.at < 900
    coalesceRef.current = { key: coalesce, at: now }
    setHistory((state) => {
      const current = state.stack[state.index]
      if (!current) return state
      const next = produce(current)
      const base = state.stack.slice(0, state.index + 1)
      if (merge && base.length > 1) base[base.length - 1] = next
      else base.push(next)
      const stack = base.slice(-100)
      return { stack, index: stack.length - 1 }
    })
  }, [])

  const update = useCallback(
    (fn: (draft: EditState) => void, coalesce?: string) =>
      apply((current) => {
        const draft = structuredClone(current)
        fn(draft)
        return draft
      }, coalesce),
    [apply],
  )

  const undo = useCallback(() => {
    coalesceRef.current = { at: 0 }
    setHistory((state) => ({ ...state, index: Math.max(0, state.index - 1) }))
  }, [])
  const redo = useCallback(() => {
    coalesceRef.current = { at: 0 }
    setHistory((state) => ({ ...state, index: Math.min(state.stack.length - 1, state.index + 1) }))
  }, [])

  const patchAgent = useCallback((id: string, fn: (message: AgentMessage) => AgentMessage) => {
    setMessages((list) => list.map((message) => (message.id === id && message.role === 'agent' ? fn(message) : message)))
  }, [])

  const reporterFor = useCallback(
    (messageId: string, isCancelled: () => boolean = () => false): StepReporter => ({
      begin(label, target) {
        const stepId = uid()
        const patch = (fn: (message: AgentMessage) => AgentMessage) => {
          if (!isCancelled()) patchAgent(messageId, fn)
        }
        patch((message) => ({ ...message, steps: [...message.steps, { id: stepId, label, status: 'running' }] }))
        if (target && !isCancelled()) setCursor({ target, key: Date.now() })
        const set = (changes: Partial<AgentStep>) => patch((message) => ({ ...message, steps: message.steps.map((step) => (step.id === stepId ? { ...step, ...changes } : step)) }))
        return {
          update: (detail) => set({ detail }),
          done: (detail) => set(detail === undefined ? { status: 'done' } : { status: 'done', detail }),
          skip: (detail) => set({ status: 'skipped', detail }),
          fail: (detail) => set({ status: 'failed', detail }),
          cancel: () =>
            patchAgent(messageId, (message) => ({
              ...message,
              steps: message.steps.map((step) => (step.id === stepId ? { ...step, status: 'cancelled', detail: 'Cancelled' } : step)),
            })),
        }
      },
    }),
    [patchAgent],
  )

  const ensureTranscript = useCallback(async (lang: string, task: 'transcribe' | 'translate', onProgress: (detail: string) => void, signal: AbortSignal) => {
    const audio = live.current.analysis?.audio
    if (!audio) throw new Error('There is no audio to transcribe.')
    const words = await transcribeAudio(audio, lang, task, onProgress, signal)
    if (signal.aborted) throw new DOMException('Transcription cancelled', 'AbortError')
    const next: Transcript = { words, language: lang, task }
    setTranscript(next)
    return next
  }, [])

  const runAgent = useCallback(
    async (raw: string) => {
      const text = raw.trim()
      const info = live.current.media
      if (!text || !info || workingRef.current) return
      workingRef.current = true
      setWorking(true)
      const agentId = uid()
      const controller = new AbortController()
      actionController.current = controller
      setMessages((list) => [...list, { id: uid(), role: 'user', text }, { id: agentId, role: 'agent', heading: '', groupLabel: 'Working on it', steps: [], status: 'working', startedAt: Date.now() }])
      const finish = (changes: Partial<AgentMessage>) => patchAgent(agentId, (message) => ({ ...message, status: 'done', finishedAt: Date.now(), ...changes }))
      try {
        const ready = await (analysisPromise.current ?? Promise.reject(new Error('Your media is still loading.')))
        const current = live.current.edit
        if (!current) throw new Error('Your media is still loading.')
        const reporter = reporterFor(agentId, () => controller.signal.aborted)

        // 1. The conversational agent (needs the API server with an NVIDIA key).
        const thinking = reporter.begin('Thinking', 'preview')
        let answer: Awaited<ReturnType<typeof askAgent>> = null
        let agentError: string | undefined
        try {
          answer = await askAgent(text, chatHistory.current, editorContext(info, current, ready, live.current.transcript), controller.signal)
          if (answer) thinking.done(answer.model ? `FrameCut Agent · ${answer.model.split('/').pop()}` : undefined)
          else thinking.skip('Agent server offline — using the quick local planner')
        } catch (error) {
          if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
            thinking.cancel()
            throw error
          }
          agentError = error instanceof Error ? error.message : 'The agent could not answer.'
          thinking.fail(agentError)
        }
        if (agentError) {
          finish({ groupLabel: 'AI unavailable', summary: agentError, chips: suggestionChips(info, current, ready) })
          return
        }
        if (answer) {
          chatHistory.current.push({ role: 'user', text })
          if (!intentHasEdits(answer.intent)) {
            // Conversation only: a reply, a question back, or an honest "can't do that".
            chatHistory.current.push({ role: 'assistant', text: answer.reply })
            finish({ groupLabel: 'Replied', summary: answer.reply, chips: answer.suggestions.length ? answer.suggestions : suggestionChips(info, current, ready) })
            return
          }
          const result = await executeIntent(answer.intent, current, { media: info, analysis: ready, transcript: live.current.transcript, defaultLanguage: live.current.language, ensureTranscript, signal: controller.signal }, reporter)
          if (controller.signal.aborted) throw new DOMException('Action cancelled', 'AbortError')
          apply(() => result.next)
          setSelected(null)
          chatHistory.current.push({ role: 'assistant', text: `${answer.reply}\n(Applied: ${result.summary})` })
          finish({ groupLabel: 'Edited in timeline', summary: `${answer.reply}\n\n${result.summary}`, chips: answer.suggestions.length ? answer.suggestions : result.chips })
          return
        }

        // 2. Fallback: the local keyword planner (or the older NIM planner).
        const planning = reporter.begin('Planning the edit', 'preview')
        let intent: Intent
        try {
          const plan = await planIntent(text, info, current, controller.signal, (detail) => planning.update(detail))
          intent = plan.intent
          planning.done(plan.detail)
        } catch (error) {
          if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) planning.cancel()
          else planning.fail(error instanceof Error ? error.message : 'The edit plan could not be created.')
          throw error
        }
        if (isEmptyIntent(intent)) {
          finish({
            groupLabel: 'Replied',
            summary:
              info.kind === 'video'
                ? 'I can remove pauses, cut to a target length, add word-timed captions, track a face through a moving crop, reframe for TikTok, Reels or YouTube, punch in on cuts, change the speed, clean up the audio, add a hook title and grade the color. Try one of these:'
                : 'For photos I can apply a look, crop for any platform, adjust light and color, and add a title. Try one of these:',
            chips: suggestionChips(info, current, ready),
          })
          return
        }
        const result = await executeIntent(intent, current, { media: info, analysis: ready, transcript: live.current.transcript, defaultLanguage: live.current.language, ensureTranscript, signal: controller.signal }, reporter)
        if (controller.signal.aborted) throw new DOMException('Action cancelled', 'AbortError')
        apply(() => result.next)
        setSelected(null)
        finish({ groupLabel: 'Edited in timeline', summary: result.summary, chips: result.chips })
      } catch (error) {
        if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
          finish({ status: 'cancelled', summary: 'Cancelled. You can continue editing or start another action.' })
        } else {
          finish({ status: 'error', summary: error instanceof Error ? error.message : 'Something went wrong.' })
        }
      } finally {
        if (actionController.current === controller) actionController.current = null
        workingRef.current = false
        setWorking(false)
        setCursor(null)
      }
    },
    [apply, ensureTranscript, patchAgent, reporterFor],
  )
  const runAgentRef = useRef(runAgent)
  runAgentRef.current = runAgent

  // Load the file, then analyze it step by step in the agent thread.
  useEffect(() => {
    let cancelled = false
    const isCancelled = () => cancelled
    const url = URL.createObjectURL(file)
    const kind = file.type.startsWith('image/') ? 'image' : 'video'
    const sizeLabel = formatBytes(file.size)
    const agentId = uid()
    const userId = uid()
    setMedia(null)
    setAnalysis(null)
    setTranscript(null)
    setLoadError('')
    setSource(null)
    setLookImage(null)
    setSelected(null)
    setPlaying(false)
    analysisPromise.current = null
    timeStore.set(0)
    setMessages([
      { id: userId, role: 'user', text: kind === 'video' ? 'Here’s my video.' : 'Here’s my photo.', attachment: { name: file.name, meta: `${kind === 'video' ? 'Video' : 'Photo'} · ${sizeLabel}` } },
      { id: agentId, role: 'agent', heading: '', groupLabel: 'Analyzing media', steps: [], status: 'working', startedAt: Date.now() },
    ])
    const report = reporterFor(agentId, isCancelled)
    const setThumb = (thumb: string) => {
      if (cancelled) return
      setMessages((list) => list.map((message) => (message.id === userId && message.role === 'user' && message.attachment ? { ...message, attachment: { ...message.attachment, thumb } } : message)))
    }
    const stop = () => {
      throw new Error('cancelled')
    }

    const work = (async () => {
      const read = report.begin(kind === 'video' ? 'Reading the video' : 'Reading the photo', 'preview')
      let info: MediaInfo
      let image: HTMLImageElement | null = null
      if (kind === 'video') {
        const probe = await probeVideo(url)
        if (!probe.duration) throw new Error('This video’s length couldn’t be read.')
        info = { kind, file, url, name: file.name, duration: probe.duration, width: probe.width, height: probe.height }
        read.done(`${formatDuration(info.duration)} · ${info.width}×${info.height} · ${sizeLabel}`)
      } else {
        const probe = await probeImage(url)
        image = probe.image
        info = { kind, file, url, name: file.name, duration: 0, width: probe.width, height: probe.height }
        read.done(`${info.width}×${info.height} · ${sizeLabel}`)
      }
      if (cancelled) stop()
      setMedia(info)
      setHistory({ stack: [initialEditState(info)], index: 0 })

      if (image) {
        setSource(image)
        setLookImage(image)
        const light = report.begin('Measuring light and color', 'preview')
        const { thumb, luma } = sampleImage(image)
        setThumb(thumb)
        light.done(luma < 0.36 ? 'Underexposed — Enhance will lift it' : luma > 0.7 ? 'Bright, high-key exposure' : 'Balanced exposure')
        return { info, result: emptyAnalysis([{ time: 0, url: thumb }], [], luma) }
      }

      const frames = report.begin('Scanning frames for scenes', 'video')
      let scan = { thumbnails: [] as Thumbnail[], scenes: [] as number[], averageLuma: 0.5 }
      try {
        scan = await scanFrames(url, info.duration, info.width, info.height, (done, total) => {
          if (!cancelled) frames.update(`${done} of ${total} frames`)
        })
        frames.done(scan.scenes.length ? `${scan.scenes.length + 1} scenes detected` : 'One continuous scene')
      } catch {
        frames.skip('Thumbnails aren’t available for this format')
      }
      if (cancelled) stop()
      const middle = scan.thumbnails[Math.floor(scan.thumbnails.length / 2)]?.url
      if (middle) {
        setThumb(middle)
        void loadImage(middle).then((loaded) => !cancelled && setLookImage(loaded))
      }
      setAnalysis(emptyAnalysis(scan.thumbnails, scan.scenes, scan.averageLuma))

      const audioStep = report.begin('Analyzing the audio', 'audio')
      const samples = await decodeAudio(file).catch(() => null)
      if (cancelled) stop()
      if (!samples) {
        audioStep.skip('No audio track found')
        return { info, result: emptyAnalysis(scan.thumbnails, scan.scenes, scan.averageLuma) }
      }
      const rms = computeRms(samples)
      const profile = loudnessProfile(rms)
      audioStep.done(profile.dynamicRangeDb < 10 ? 'Steady sound — likely music or ambience' : `Waveform ready · ${Math.round(profile.dynamicRangeDb)} dB dynamic range`)
      const pauses = report.begin('Finding pauses', 'audio')
      const silences = detectSilences(rms, 0.5)
      pauses.done(silences.length ? `${silences.length} pauses · ${formatSeconds(totalDuration(silences))} of silence` : 'No long pauses')
      const result: Analysis = {
        thumbnails: scan.thumbnails,
        scenes: scan.scenes,
        hasAudio: true,
        audio: samples,
        rms,
        rmsWindow: 0.02,
        peaks: computePeaks(samples),
        peaksPerSecond: 50,
        silences,
        speechRatio: speechRatio(info.duration, silences),
        speechRms: profile.speechRms,
        averageLuma: scan.averageLuma,
      }
      return { info, result }
    })()

    analysisPromise.current = work.then(({ result }) => result)
    analysisPromise.current.catch(() => undefined)
    work
      .then(({ info, result }) => {
        if (cancelled) return
        setAnalysis(result)
        patchAgent(agentId, (message) => ({ ...message, status: 'done', finishedAt: Date.now(), heading: 'Analyzed.', summary: analysisSummary(info, result), chips: initialPrompt ? [] : suggestionChips(info, initialEditState(info), result) }))
        setCursor(null)
        if (initialPrompt) window.setTimeout(() => void runAgentRef.current(initialPrompt), 60)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        const message = error instanceof Error ? error.message : 'This file couldn’t be opened.'
        setLoadError(message)
        patchAgent(agentId, (agent) => ({ ...agent, status: 'error', finishedAt: Date.now(), heading: 'I couldn’t open this file.', summary: `${message} Try another file — MP4 (H.264) and JPG work everywhere.` }))
        setCursor(null)
      })

    return () => {
      actionController.current?.abort()
      cancelled = true
      // Revoke only after in-flight probes settle, so cancelled loads don't hit a dead URL.
      void work.catch(() => undefined).finally(() => URL.revokeObjectURL(url))
      void graphRef.current?.context.close()
      graphRef.current = null
    }
  }, [file, initialPrompt, patchAgent, reporterFor, timeStore])

  const attachVideo = useCallback((element: HTMLVideoElement | null) => {
    videoRef.current = element
    if (element) setSource(element)
  }, [])

  const ensureAudioGraph = useCallback(() => {
    const video = videoRef.current
    if (!video) return null
    if (!graphRef.current) {
      try {
        graphRef.current = createAudioGraph(video)
      } catch {
        return null
      }
    }
    const { edit: current, normalizeGain: gain, previewMuted: muted } = live.current
    if (current) applyAudioSettings(graphRef.current, current.audio, gain, !muted && !exportingRef.current)
    void graphRef.current.context.resume()
    return graphRef.current
  }, [])

  useEffect(() => {
    if (graphRef.current && edit) applyAudioSettings(graphRef.current, edit.audio, normalizeGain, !previewMuted && !exporting)
  }, [edit, normalizeGain, previewMuted, exporting])

  useEffect(() => {
    if (videoRef.current && !exporting && edit) videoRef.current.playbackRate = edit.speed
  }, [edit, exporting])

  useEffect(() => {
    const video = source instanceof HTMLVideoElement ? source : null
    if (!video) return
    const onPause = () => {
      if (!exportingRef.current) setPlaying(false)
    }
    const onSeeked = () => timeStore.set(video.currentTime)
    video.addEventListener('pause', onPause)
    video.addEventListener('seeked', onSeeked)
    return () => {
      video.removeEventListener('pause', onPause)
      video.removeEventListener('seeked', onSeeked)
    }
  }, [source, timeStore])

  // Playback follows the edit: removed parts are skipped in real time.
  useEffect(() => {
    const video = videoRef.current
    if (!playing || exporting || !video) return
    let raf = 0
    const tick = () => {
      const segments = live.current.edit?.segments ?? []
      const time = video.currentTime
      const index = segmentIndexAt(segments, time)
      const current = index >= 0 ? segments[index] : null
      if (!current || time >= current.end - 0.02) {
        const next = current ? segments[index + 1] : segments.find((segment) => segment.start > time)
        if (next) video.currentTime = next.start
        else if (live.current.loop && segments.length) video.currentTime = segments[0].start
        else {
          video.pause()
          setPlaying(false)
          timeStore.set(segments[segments.length - 1]?.end ?? time)
          return
        }
      }
      timeStore.set(video.currentTime)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, exporting, timeStore])

  // After cuts change, keep a paused playhead on footage that still exists.
  useEffect(() => {
    const video = videoRef.current
    if (!video || !edit || !isVideo || !video.paused) return
    if (segmentIndexAt(edit.segments, video.currentTime) < 0) {
      video.currentTime = outputToSource(edit.segments, sourceToOutput(edit.segments, video.currentTime))
      timeStore.set(video.currentTime)
    }
    if (selected !== null && selected >= edit.segments.length) setSelected(null)
  }, [edit, isVideo, selected, timeStore])

  const togglePlay = useCallback(async () => {
    const video = videoRef.current
    const current = live.current.edit
    if (!video || !current || exportingRef.current) return
    if (!video.paused) {
      video.pause()
      setPlaying(false)
      return
    }
    ensureAudioGraph()
    const segments = current.segments
    const time = video.currentTime
    const last = segments[segments.length - 1]
    if (!last || time >= last.end - 0.05) video.currentTime = segments[0]?.start ?? 0
    else if (segmentIndexAt(segments, time) < 0) video.currentTime = segments.find((segment) => segment.start > time)?.start ?? segments[0].start
    video.playbackRate = current.speed
    try {
      await video.play()
      setPlaying(true)
    } catch {
      setPlaying(false)
    }
  }, [ensureAudioGraph])

  const seekSource = useCallback(
    (time: number) => {
      const video = videoRef.current
      if (!video) return
      video.currentTime = clamp(time, 0, Number.isFinite(video.duration) ? video.duration : time)
      timeStore.set(video.currentTime)
    },
    [timeStore],
  )

  const seekOutput = useCallback(
    (output: number) => {
      const current = live.current.edit
      if (!current) return
      const length = totalDuration(current.segments) / current.speed
      seekSource(outputToSource(current.segments, clamp(output, 0, length) * current.speed))
    },
    [seekSource],
  )

  const toOutput = useCallback((time: number) => (edit && isVideo ? sourceToOutput(edit.segments, time) / edit.speed : 0), [edit, isVideo])
  const outputDuration = edit && isVideo ? totalDuration(edit.segments) / edit.speed : 0

  const jump = useCallback(
    (direction: -1 | 1) => {
      if (!edit) return
      const now = toOutput(videoRef.current?.currentTime ?? 0)
      const boundaries = [0]
      edit.segments.forEach((segment) => boundaries.push(boundaries[boundaries.length - 1] + (segment.end - segment.start) / edit.speed))
      const target = direction > 0 ? boundaries.find((value) => value > now + 0.05) : [...boundaries].reverse().find((value) => value < now - 0.05)
      if (target !== undefined) seekOutput(target)
    },
    [edit, seekOutput, toOutput],
  )

  const splitAtPlayhead = useCallback(() => {
    const time = videoRef.current?.currentTime ?? 0
    const current = live.current.edit
    if (!current || live.current.media?.kind !== 'video') return
    const index = segmentIndexAt(current.segments, time)
    if (index < 0) return
    const segment = current.segments[index]
    if (time - segment.start < 0.1 || segment.end - time < 0.1) return
    update((draft) => void draft.segments.splice(index, 1, { start: segment.start, end: time }, { start: time, end: segment.end }))
    setSelected(index + 1)
  }, [update])

  const deleteSelected = useCallback(() => {
    const current = live.current.edit
    if (selected === null || !current || current.segments.length <= 1) return
    update((draft) => void draft.segments.splice(selected, 1))
    setSelected(null)
  }, [selected, update])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (exportOpen || target.closest('input, textarea, select, [contenteditable="true"]')) return
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        redo()
        return
      }
      if (!isVideo || mod) return
      if (event.code === 'Space') {
        event.preventDefault()
        void togglePlay()
      } else if (event.key.toLowerCase() === 's') splitAtPlayhead()
      else if (event.key === 'Delete' || event.key === 'Backspace') deleteSelected()
      else if (event.key === 'ArrowLeft') seekSource((videoRef.current?.currentTime ?? 0) - 1 / 30)
      else if (event.key === 'ArrowRight') seekSource((videoRef.current?.currentTime ?? 0) + 1 / 30)
      else if (event.key === 'Home') seekOutput(0)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [deleteSelected, exportOpen, isVideo, redo, seekOutput, seekSource, splitAtPlayhead, togglePlay, undo])

  // The agent cursor glides to whichever part of the editor it is working on.
  useEffect(() => {
    if (!cursor) {
      setCursorPos(null)
      return
    }
    const root = workspaceRef.current
    const target = root?.querySelector<HTMLElement>(`[data-agent-target="${cursor.target}"]`) ?? root?.querySelector<HTMLElement>('[data-agent-target="preview"]')
    if (!root || !target) return
    const rect = target.getBoundingClientRect()
    const base = root.getBoundingClientRect()
    const left = Math.max(rect.left, base.left)
    const right = Math.min(rect.right, base.right)
    setCursorPos({
      x: clamp(left - base.left + (right - left) * (0.25 + Math.random() * 0.5), 16, base.width - 170),
      y: clamp(rect.top - base.top + rect.height * (0.3 + Math.random() * 0.4), 16, base.height - 40),
    })
  }, [cursor])

  const groups = useMemo<CaptionGroup[]>(() => (transcript ? buildGroups(transcript.words, edit?.captions.style ?? 'bold') : []), [transcript, edit?.captions.style])
  const grade = useMemo(() => buildGrade(edit?.look ?? 'original', edit?.adjust ?? neutralAdjustments), [edit?.look, edit?.adjust])

  const frameAt = useCallback(
    (sourceTime: number, segmentIndex: number | undefined, still: boolean): FrameOptions => {
      const current = edit!
      const video = media?.kind === 'video'
      const index = segmentIndex ?? (video ? segmentIndexAt(current.segments, sourceTime) : 0)
      const outputTime = video ? sourceToOutput(current.segments, sourceTime) / current.speed : 0
      const text = current.title.text.trim()
      let title: TitleFrame | null = null
      if (current.title.enabled && text) {
        if (!video) title = { text, elapsed: 1, duration: Infinity }
        else if (outputTime < current.title.duration) title = { text, elapsed: still ? clamp(outputTime, 0.35, Math.max(0.35, current.title.duration - 0.31)) : outputTime, duration: current.title.duration }
      }
      return {
        fit: current.fit,
        focusX:
          current.faceTrack?.length && media
            ? faceFocusXAt(current.faceTrack, sourceTime, media.width, media.height, aspectRatioOf(current.aspect, media.width, media.height))
            : current.focusX,
        zoom: current.zoomCuts && index % 2 === 1 ? 1.15 : 1,
        grade,
        caption: video && current.captions.enabled && groups.length ? captionFrameAt(groups, sourceTime, current.captions.style, current.captions.position) : null,
        title,
      }
    },
    [edit, grade, groups, media],
  )

  const renderExport = useCallback(
    async (target: Quality, signal: AbortSignal, onProgress: (fraction: number) => void, onPaused: (paused: boolean) => void): Promise<ExportResult> => {
      const info = live.current.media!
      const current = live.current.edit!
      const size = outputSize(current.aspect, info.width, info.height, target)
      if (info.kind === 'image') {
        const image = source as HTMLImageElement
        return exportImage(size.width, size.height, (ctx) => drawFrame(ctx, image, info.width, info.height, size.width, size.height, frameAt(0, 0, true)), 'image/png')
      }
      const video = videoRef.current!
      video.pause()
      setPlaying(false)
      const graph = ensureAudioGraph()
      exportingRef.current = true
      setExporting(true)
      if (graph) applyAudioSettings(graph, current.audio, live.current.normalizeGain, false)
      const resumeAt = video.currentTime
      try {
        return await exportVideo({
          video,
          audioStream: graph && live.current.analysis?.hasAudio && !current.audio.muted ? graph.stream.stream : null,
          width: size.width,
          height: size.height,
          segments: current.segments,
          speed: current.speed,
          draw: (ctx, time, index, width, height) => drawFrame(ctx, video, info.width, info.height, width, height, frameAt(time, index, false)),
          onProgress,
          onPausedChange: onPaused,
          signal,
        })
      } finally {
        exportingRef.current = false
        setExporting(false)
        video.currentTime = resumeAt
        timeStore.set(resumeAt)
        if (graph && live.current.edit) applyAudioSettings(graph, live.current.edit.audio, live.current.normalizeGain, !live.current.previewMuted)
      }
    },
    [ensureAudioGraph, frameAt, source, timeStore],
  )

  const tabs = TABS.filter((item) => isVideo || !item.videoOnly)
  const activeTab: EditorTab = !isVideo && (tab === 'audio' || tab === 'structure') ? 'edit' : tab
  const ratio = media && edit ? aspectRatioOf(edit.aspect, media.width, media.height) : 16 / 9
  const ready = !!media && !!analysis && !loadError

  return (
    <div className="editor">
      <AgentPanel messages={messages} working={working} ready={ready} kind={media?.kind ?? null} quality={quality} onQuality={setQuality} onSend={(text) => void runAgent(text)} onCancel={() => actionController.current?.abort()} onReplace={onReplace} onNewProject={onExit} />

      <div className="workspace" ref={workspaceRef}>
        <header className="workbar">
          <div className="workbar-tabs" role="tablist" aria-label="Editor panels">
            {tabs.map((item) => (
              <button key={item.id} role="tab" aria-selected={activeTab === item.id} className={activeTab === item.id ? 'on' : undefined} onClick={() => setTab(item.id)}>
                <Icon name={item.icon} size={15} />
                {!isVideo && item.imageLabel ? item.imageLabel : item.label}
              </button>
            ))}
          </div>
          <div className="workbar-actions">
            <button className="icon-button" title="Undo (Ctrl+Z)" onClick={undo} disabled={history.index <= 0}>
              <Icon name="undo" />
            </button>
            <button className="icon-button" title="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={history.index >= history.stack.length - 1}>
              <Icon name="redo" />
            </button>
            <span className="workbar-divider" />
            <button className="primary-button" onClick={() => setExportOpen(true)} disabled={!ready || !edit}>
              <Icon name="download" size={15} />
              Export
            </button>
          </div>
        </header>

        <section className="viewer">
          {media && edit ? (
            <PreviewStage source={source} sourceWidth={media.width} sourceHeight={media.height} ratio={ratio} frameAt={frameAt}>
              {exporting && (
                <span className="stage-badge">
                  <Icon name="loader" size={13} spin />
                  Rendering your export
                </span>
              )}
            </PreviewStage>
          ) : (
            <div className="stage" data-agent-target="preview">
              {loadError ? (
                <div className="load-error">
                  <Icon name="alert" size={24} />
                  <b>We couldn’t open this file</b>
                  <p>{loadError}</p>
                  <button className="primary-button" onClick={onExit}>
                    Choose another file
                  </button>
                </div>
              ) : (
                <div className="loading-media">
                  <Icon name="loader" size={24} spin />
                  <span>Opening your media…</span>
                </div>
              )}
            </div>
          )}
          {isVideo && edit && (
            <Transport
              timeStore={timeStore}
              toOutput={toOutput}
              duration={outputDuration}
              playing={playing}
              loop={loop}
              muted={previewMuted}
              aspectLabel={edit.aspect === 'original' ? `${media.width}×${media.height}` : edit.aspect}
              onToggle={() => void togglePlay()}
              onSeekOutput={seekOutput}
              onJump={jump}
              onLoop={() => setLoop((value) => !value)}
              onMute={() => setPreviewMuted((value) => !value)}
            />
          )}
        </section>

        <section className="dock">
          {media && edit ? (
            <>
              <SidePanel
                tab={activeTab}
                media={media}
                edit={edit}
                analysis={analysis}
                transcript={transcript}
                groups={groups}
                update={update}
                working={working}
                language={language}
                normalizeGain={normalizeGain}
                previewImage={lookImage}
                onLanguage={setLanguage}
                onPrompt={(text) => void runAgent(text)}
                onEditCaption={(group, text) => setTranscript((current) => (current ? { ...current, words: replaceGroupText(current.words, group, text) } : current))}
                onSeekSource={seekSource}
              />
              {isVideo ? (
                <Timeline
                  edit={edit}
                  analysis={analysis}
                  groups={groups}
                  timeStore={timeStore}
                  outputDuration={outputDuration}
                  toOutput={toOutput}
                  sourceAspect={media.width / media.height}
                  playing={playing}
                  selected={selected}
                  onSelect={setSelected}
                  onSeekOutput={seekOutput}
                  onSplit={splitAtPlayhead}
                  onDelete={deleteSelected}
                  onToggleCaptions={() => update((draft) => void (draft.captions.enabled = !draft.captions.enabled))}
                  onToggleTitle={() => update((draft) => void (draft.title.enabled = !draft.title.enabled))}
                  onToggleMute={() => update((draft) => void (draft.audio.muted = !draft.audio.muted))}
                />
              ) : (
                <LookStrip edit={edit} update={update} previewImage={lookImage} />
              )}
            </>
          ) : (
            <div className="dock-placeholder">
              <div className="lane-skeleton" />
            </div>
          )}
        </section>

        {cursorPos && (
          <div className="agent-cursor" style={{ transform: `translate(${cursorPos.x}px, ${cursorPos.y}px)` }} aria-hidden="true">
            <Icon name="pointer" size={18} />
            <span>FrameCut Agent</span>
          </div>
        )}
      </div>

      {isVideo && media && <video key={media.url} ref={attachVideo} className="source-media" src={media.url} preload="auto" playsInline />}
      {exportOpen && media && edit && <ExportDialog media={media} edit={edit} quality={quality} onQuality={setQuality} onClose={() => setExportOpen(false)} render={renderExport} />}
    </div>
  )
}
