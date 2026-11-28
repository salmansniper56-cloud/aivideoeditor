import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Icon } from '../components/Icon'
import { drawFrame, type FrameOptions } from '../lib/renderer'
import { clamp, formatTimecode } from '../lib/time'
import { useTime, type TimeStore } from '../lib/timeStore'

interface PreviewStageProps {
  source: HTMLVideoElement | HTMLImageElement | null
  sourceWidth: number
  sourceHeight: number
  ratio: number
  frameAt: (sourceTime: number, segmentIndex: number | undefined, still: boolean) => FrameOptions
  children?: ReactNode
}

/** Live, frame-accurate preview drawn with the same renderer used for export. */
export default function PreviewStage({ source, sourceWidth, sourceHeight, ratio, frameAt, children }: PreviewStageProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const frameRef = useRef(frameAt)
  const dirty = useRef(true)
  const [size, setSize] = useState({ width: 0, height: 0 })
  frameRef.current = frameAt

  useEffect(() => {
    dirty.current = true
  }, [frameAt, size, source, ratio])

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const measure = () => {
      const availableW = Math.max(40, wrap.clientWidth - 48)
      const availableH = Math.max(40, wrap.clientHeight - 40)
      const width = Math.min(availableW, availableH * ratio)
      setSize({ width: Math.floor(width), height: Math.floor(width / ratio) })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [ratio])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !size.width) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(size.width * dpr)
    canvas.height = Math.round(size.height * dpr)
    dirty.current = true
  }, [size])

  useEffect(() => {
    if (!(source instanceof HTMLVideoElement)) return
    const markDirty = () => {
      dirty.current = true
    }
    const events = ['seeked', 'loadeddata', 'canplay', 'pause']
    events.forEach((event) => source.addEventListener(event, markDirty))
    return () => events.forEach((event) => source.removeEventListener(event, markDirty))
  }, [source])

  useEffect(() => {
    void document.fonts?.load('800 40px Manrope').then(() => {
      dirty.current = true
    })
  }, [])

  useEffect(() => {
    let raf = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const canvas = canvasRef.current
      if (!canvas || !source || !canvas.width) return
      const video = source instanceof HTMLVideoElement ? source : null
      if (video && video.readyState < 2) return
      const live = !!video && !video.paused
      if (!live && !dirty.current) return
      dirty.current = false
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      drawFrame(ctx, source, sourceWidth, sourceHeight, canvas.width, canvas.height, frameRef.current(video ? video.currentTime : 0, undefined, !live))
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [source, sourceWidth, sourceHeight])

  return (
    <div className="stage" ref={wrapRef} data-agent-target="preview">
      <canvas ref={canvasRef} className="stage-canvas" style={{ width: size.width, height: size.height, opacity: source ? 1 : 0 }} />
      {children}
    </div>
  )
}

function Scrubber({ value, duration, onSeek }: { value: number; duration: number; onSeek: (output: number) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const seekFrom = (event: PointerEvent<HTMLDivElement>) => {
    const rect = ref.current!.getBoundingClientRect()
    onSeek(clamp((event.clientX - rect.left) / rect.width, 0, 1) * duration)
  }
  const fraction = duration > 0 ? clamp(value / duration, 0, 1) : 0
  return (
    <div
      ref={ref}
      className="scrubber"
      role="slider"
      aria-label="Playhead"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(value)}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        seekFrom(event)
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) seekFrom(event)
      }}
    >
      <div className="scrubber-track">
        <div className="scrubber-fill" style={{ width: `${fraction * 100}%` }} />
      </div>
      <div className="scrubber-knob" style={{ left: `${fraction * 100}%` }} />
    </div>
  )
}

interface TransportProps {
  timeStore: TimeStore
  toOutput: (sourceTime: number) => number
  duration: number
  playing: boolean
  loop: boolean
  muted: boolean
  aspectLabel: string
  onToggle: () => void
  onSeekOutput: (output: number) => void
  onJump: (direction: -1 | 1) => void
  onLoop: () => void
  onMute: () => void
}

export function Transport({ timeStore, toOutput, duration, playing, loop, muted, aspectLabel, onToggle, onSeekOutput, onJump, onLoop, onMute }: TransportProps) {
  const output = toOutput(useTime(timeStore))
  return (
    <div className="transport">
      <Scrubber value={output} duration={duration} onSeek={onSeekOutput} />
      <div className="transport-row">
        <div className="timecode">
          <b>{formatTimecode(output)}</b>
          <span>/ {formatTimecode(duration)}</span>
        </div>
        <div className="transport-buttons">
          <button title="Back to start (Home)" onClick={() => onSeekOutput(0)}>
            <Icon name="skipBack" />
          </button>
          <button title="Previous cut" onClick={() => onJump(-1)}>
            <Icon name="chevronLeft" size={18} />
          </button>
          <button className="play-button" title={playing ? 'Pause (Space)' : 'Play (Space)'} onClick={onToggle}>
            <Icon name={playing ? 'pause' : 'play'} size={18} />
          </button>
          <button title="Next cut" onClick={() => onJump(1)}>
            <Icon name="chevronRight" size={18} />
          </button>
          <button title="Loop" className={loop ? 'on' : undefined} onClick={onLoop}>
            <Icon name="repeat" />
          </button>
        </div>
        <div className="transport-right">
          <button title={muted ? 'Unmute preview' : 'Mute preview'} onClick={onMute}>
            <Icon name={muted ? 'volumeOff' : 'volume'} />
          </button>
          <span className="aspect-chip">{aspectLabel}</span>
        </div>
      </div>
    </div>
  )
}
