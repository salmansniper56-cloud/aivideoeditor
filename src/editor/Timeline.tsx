import { useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { Icon } from '../components/Icon'
import type { CaptionGroup } from '../lib/captions'
import { clamp, formatDuration, segmentIndexAt } from '../lib/time'
import { useTime, type TimeStore } from '../lib/timeStore'
import type { Analysis, EditState, Thumbnail } from '../lib/types'

const RULER_H = 26
const TITLE_H = 28
const CAPTION_H = 28
const VIDEO_H = 54
const AUDIO_H = 46
const PAD_RIGHT = 40

function nearestThumb(thumbs: Thumbnail[], time: number) {
  if (!thumbs.length) return ''
  let low = 0
  let high = thumbs.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (thumbs[mid].time < time) low = mid + 1
    else high = mid
  }
  const prev = thumbs[Math.max(0, low - 1)]
  return Math.abs(prev.time - time) < Math.abs(thumbs[low].time - time) ? prev.url : thumbs[low].url
}

function rulerLabel(seconds: number, step: number) {
  if (step >= 1) return formatDuration(seconds)
  return `${formatDuration(Math.floor(seconds))}.${Math.round((seconds % 1) * 10)}`
}

function Playhead({ timeStore, toOutput, pps, scrollRef, playing }: { timeStore: TimeStore; toOutput: (t: number) => number; pps: number; scrollRef: RefObject<HTMLDivElement | null>; playing: boolean }) {
  const x = toOutput(useTime(timeStore)) * pps
  useEffect(() => {
    const el = scrollRef.current
    if (!playing || !el) return
    if (x > el.scrollLeft + el.clientWidth - 60 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 80)
  }, [x, playing, scrollRef])
  return (
    <div className="playhead" style={{ transform: `translateX(${x}px)` }}>
      <span />
    </div>
  )
}

interface TimelineProps {
  edit: EditState
  analysis: Analysis | null
  groups: CaptionGroup[]
  timeStore: TimeStore
  outputDuration: number
  toOutput: (sourceTime: number) => number
  sourceAspect: number
  playing: boolean
  selected: number | null
  onSelect: (index: number | null) => void
  onSeekOutput: (output: number) => void
  onSplit: () => void
  onDelete: () => void
  onToggleCaptions: () => void
  onToggleTitle: () => void
  onToggleMute: () => void
}

export default function Timeline(p: TimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const waveRef = useRef<HTMLCanvasElement>(null)
  const [view, setView] = useState({ left: 0, width: 800 })
  const [zoom, setZoom] = useState(0)
  const { segments, speed } = p.edit
  const duration = Math.max(0.5, p.outputDuration)
  const fitPx = Math.max(0.5, (view.width - PAD_RIGHT) / duration)
  const maxPx = Math.max(fitPx * 1.01, 180)
  const pps = fitPx * Math.pow(maxPx / fitPx, zoom)
  const contentWidth = Math.ceil(duration * pps + PAD_RIGHT)
  const thumbs = p.analysis?.thumbnails ?? []
  const tileW = clamp(VIDEO_H * p.sourceAspect, 40, 100)

  const layout = useMemo(() => {
    let cursor = 0
    return segments.map((segment, index) => {
      const length = (segment.end - segment.start) / speed
      const item = { index, start: segment.start, end: segment.end, x: cursor * pps, w: length * pps }
      cursor += length
      return item
    })
  }, [segments, speed, pps])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let raf = 0
    const sync = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setView({ left: el.scrollLeft, width: el.clientWidth }))
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    el.addEventListener('scroll', sync, { passive: true })
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', sync)
      cancelAnimationFrame(raf)
    }
  }, [])

  // Keep the playhead in view when zooming.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const x = p.toOutput(p.timeStore.get()) * pps
    el.scrollLeft = Math.max(0, x - el.clientWidth / 2)
  }, [zoom])

  useEffect(() => {
    const canvas = waveRef.current
    if (!canvas) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const width = Math.max(1, view.width)
    canvas.width = Math.floor(width * dpr)
    canvas.height = Math.floor(AUDIO_H * dpr)
    canvas.style.width = `${width}px`
    canvas.style.height = `${AUDIO_H}px`
    canvas.style.transform = `translateX(${view.left}px)`
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, AUDIO_H)
    const peaks = p.analysis?.peaks
    if (!peaks) return
    const perSecond = p.analysis!.peaksPerSecond
    const muted = p.edit.audio.muted
    for (const segment of layout) {
      const x0 = Math.max(segment.x, view.left)
      const x1 = Math.min(segment.x + segment.w - 1, view.left + width)
      if (x1 <= x0) continue
      ctx.fillStyle = muted ? '#232428' : '#123b37'
      ctx.beginPath()
      ctx.roundRect(x0 - view.left, 3, x1 - x0, AUDIO_H - 6, 4)
      ctx.fill()
      ctx.fillStyle = muted ? '#4a4d55' : '#3fc7b2'
      for (let x = x0; x < x1; x += 2) {
        const sourceA = segment.start + ((x - segment.x) / pps) * speed
        const binA = Math.floor(sourceA * perSecond)
        const binB = Math.max(binA + 1, Math.ceil((sourceA + (2 / pps) * speed) * perSecond))
        let peak = 0
        for (let b = binA; b < binB && b < peaks.length; b++) peak = Math.max(peak, peaks[b])
        const bar = Math.max(1, peak * (AUDIO_H - 14))
        ctx.fillRect(x - view.left, AUDIO_H / 2 - bar / 2, 1.25, bar)
      }
    }
  }, [layout, view, pps, speed, p.analysis, p.edit.audio.muted])

  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((value) => value * pps >= 72) ?? 600
  const ticks: number[] = []
  for (let t = Math.floor(view.left / pps / step) * step; t <= (view.left + view.width) / pps + step && t <= duration + step; t += step) ticks.push(t)

  const visible = (x: number, w: number) => x + w >= view.left - 200 && x <= view.left + view.width + 200
  const seekFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = contentRef.current!.getBoundingClientRect()
    p.onSeekOutput(clamp((event.clientX - rect.left) / pps, 0, p.outputDuration))
  }

  const captionBlocks = p.edit.captions.enabled
    ? p.groups.flatMap((group) => {
        if (segmentIndexAt(segments, group.start) < 0) return []
        const x = p.toOutput(group.start) * pps
        const w = Math.max(3, (p.toOutput(group.end) - p.toOutput(group.start)) * pps - 1)
        return visible(x, w) ? [{ id: group.id, x, w, text: group.words.map((word) => word.text).join(' ') }] : []
      })
    : []

  const sceneMarks = (p.analysis?.scenes ?? []).filter((scene) => segmentIndexAt(segments, scene) >= 0).map((scene) => p.toOutput(scene) * pps)

  return (
    <div className="timeline">
      <div className="tl-toolbar">
        <div className="tl-tools">
          <button title="Split at playhead (S)" onClick={p.onSplit}>
            <Icon name="scissors" size={15} />
            Split
          </button>
          <button title="Delete selected clip (Delete)" onClick={p.onDelete} disabled={p.selected === null || segments.length <= 1}>
            <Icon name="trash" size={15} />
            Delete
          </button>
        </div>
        <div className="tl-title">
          <b>Semantic timeline</b>
          <span>
            {segments.length} {segments.length === 1 ? 'clip' : 'clips'} · {formatDuration(p.outputDuration)}
          </span>
        </div>
        <div className="tl-zoom">
          <button title="Zoom out" onClick={() => setZoom((value) => clamp(value - 0.15, 0, 1))}>
            <Icon name="zoomOut" size={15} />
          </button>
          <input type="range" min={0} max={1} step={0.01} value={zoom} onChange={(event) => setZoom(Number(event.target.value))} aria-label="Timeline zoom" />
          <button title="Zoom in" onClick={() => setZoom((value) => clamp(value + 0.15, 0, 1))}>
            <Icon name="zoomIn" size={15} />
          </button>
          <button className="fit-button" onClick={() => setZoom(0)}>
            Fit
          </button>
        </div>
      </div>

      <div className="tl-body">
        <div className="tl-heads">
          <div className="tl-head" style={{ height: RULER_H }} />
          <div className="tl-head" style={{ height: TITLE_H }}>
            <span className="track-tag tag-title">T1</span>
            <span>Title</span>
            <button title={p.edit.title.enabled ? 'Hide title' : 'Show title'} onClick={p.onToggleTitle} disabled={!p.edit.title.text}>
              <Icon name={p.edit.title.enabled ? 'eye' : 'eyeOff'} size={14} />
            </button>
          </div>
          <div className="tl-head" style={{ height: CAPTION_H }}>
            <span className="track-tag tag-caption">C1</span>
            <span>Captions</span>
            <button title={p.edit.captions.enabled ? 'Hide captions' : 'Show captions'} onClick={p.onToggleCaptions} disabled={!p.groups.length}>
              <Icon name={p.edit.captions.enabled ? 'eye' : 'eyeOff'} size={14} />
            </button>
          </div>
          <div className="tl-head" style={{ height: VIDEO_H }}>
            <span className="track-tag tag-video">V1</span>
            <span>Video</span>
          </div>
          <div className="tl-head" style={{ height: AUDIO_H }}>
            <span className="track-tag tag-audio">A1</span>
            <span>Audio</span>
            <button title={p.edit.audio.muted ? 'Unmute track' : 'Mute track'} onClick={p.onToggleMute} disabled={!p.analysis?.hasAudio}>
              <Icon name={p.edit.audio.muted ? 'volumeOff' : 'volume'} size={14} />
            </button>
          </div>
        </div>

        <div className="tl-scroll" ref={scrollRef}>
          <div
            className="tl-content"
            ref={contentRef}
            style={{ width: contentWidth }}
            onPointerDown={(event) => {
              if (!(event.target as HTMLElement).closest('.clip')) p.onSelect(null)
              event.currentTarget.setPointerCapture(event.pointerId)
              seekFromPointer(event)
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) seekFromPointer(event)
            }}
          >
            <div className="tl-ruler" style={{ height: RULER_H }}>
              {ticks.map((tick) => (
                <span key={tick} className="tick" style={{ transform: `translateX(${tick * pps}px)` }}>
                  {rulerLabel(tick, step)}
                </span>
              ))}
            </div>

            <div className="lane" style={{ height: TITLE_H }} data-agent-target="title">
              {p.edit.title.enabled && p.edit.title.text && (
                <div className="tl-block tl-block-title" style={{ left: 0, width: Math.max(4, Math.min(p.edit.title.duration, p.outputDuration) * pps - 1) }}>
                  <Icon name="type" size={12} />
                  <span>{p.edit.title.text}</span>
                </div>
              )}
            </div>

            <div className="lane" style={{ height: CAPTION_H }} data-agent-target="captions">
              {captionBlocks.map((block) => (
                <div key={block.id} className="tl-block tl-block-caption" style={{ left: block.x, width: block.w }}>
                  {block.w > 36 && <span>{block.text}</span>}
                </div>
              ))}
            </div>

            <div className="lane lane-video" style={{ height: VIDEO_H }} data-agent-target="video">
              {!thumbs.length && <div className="lane-skeleton" />}
              {layout.map((segment) => {
                if (!visible(segment.x, segment.w)) return null
                const first = Math.max(0, Math.floor((view.left - 200 - segment.x) / tileW))
                const last = Math.min(Math.ceil(segment.w / tileW), Math.ceil((view.left + view.width + 200 - segment.x) / tileW))
                const tiles = []
                for (let i = first; i < last; i++) {
                  const sourceTime = Math.min(segment.end, segment.start + (((i + 0.5) * tileW) / pps) * speed)
                  tiles.push(<i key={i} style={{ left: i * tileW, width: tileW, backgroundImage: thumbs.length ? `url(${nearestThumb(thumbs, sourceTime)})` : undefined }} />)
                }
                return (
                  <div
                    key={`${segment.index}-${segment.start}`}
                    className={`clip${p.selected === segment.index ? ' selected' : ''}`}
                    style={{ left: segment.x, width: Math.max(2, segment.w - 1) }}
                    onPointerDown={() => p.onSelect(segment.index)}
                  >
                    <div className="clip-tiles">{tiles}</div>
                    {segment.w > 64 && <span className="clip-label">{formatDuration((segment.end - segment.start) / speed)}</span>}
                    {p.edit.zoomCuts && segment.index % 2 === 1 && segment.w > 34 && <span className="clip-badge">1.15×</span>}
                  </div>
                )
              })}
              {sceneMarks.map((x, index) => (
                <span key={index} className="scene-mark" style={{ transform: `translateX(${x}px)` }} title="Scene change" />
              ))}
            </div>

            <div className="lane lane-audio" style={{ height: AUDIO_H }} data-agent-target="audio">
              <canvas ref={waveRef} className="wave-canvas" />
              {!p.analysis?.peaks && <div className="lane-note">{p.analysis ? 'No audio track' : 'Analyzing audio…'}</div>}
            </div>

            <Playhead timeStore={p.timeStore} toOutput={p.toOutput} pps={pps} scrollRef={scrollRef} playing={p.playing} />
          </div>
        </div>
      </div>
    </div>
  )
}
