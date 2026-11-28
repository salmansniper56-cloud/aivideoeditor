import type { CaptionFrame } from './captions'
import type { Grade } from './looks'
import { clamp } from './time'
import type { AspectId, FitMode, Quality } from './types'

export const canvasFilterSupported = typeof CanvasRenderingContext2D !== 'undefined' && 'filter' in CanvasRenderingContext2D.prototype

export interface TitleFrame {
  text: string
  elapsed: number
  duration: number
}

export interface FrameOptions {
  fit: FitMode
  focusX: number
  zoom: number
  grade: Grade
  caption: CaptionFrame | null
  title: TitleFrame | null
}

const RATIOS: Record<Exclude<AspectId, 'original'>, number> = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:5': 4 / 5 }

export function aspectRatioOf(aspect: AspectId, width: number, height: number) {
  return aspect === 'original' ? width / height : RATIOS[aspect]
}

export function outputSize(aspect: AspectId, width: number, height: number, quality: Quality) {
  const ratio = aspectRatioOf(aspect, width, height)
  const longSide = quality === 'draft' ? 1280 : quality === 'hd' ? 1920 : Math.min(3840, Math.max(1920, width, height))
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2)
  return ratio >= 1 ? { width: even(longSide), height: even(longSide / ratio) } : { width: even(longSide * ratio), height: even(longSide) }
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  if ('roundRect' in ctx) ctx.roundRect(x, y, w, h, r)
  else (ctx as CanvasRenderingContext2D).rect(x, y, w, h)
}

function coverRect(srcW: number, srcH: number, targetRatio: number, zoom: number, focusX: number) {
  let w = srcW
  let h = srcH
  if (srcW / srcH > targetRatio) w = srcH * targetRatio
  else h = srcW / targetRatio
  w /= zoom
  h /= zoom
  const maxX = srcW - w
  const maxY = srcH - h
  // Vertical crops sit slightly above center, where faces usually are.
  return { x: clamp(maxX / 2 + (maxX / 2) * focusX, 0, maxX), y: clamp(maxY * 0.42, 0, maxY), w, h }
}

/** Draws one finished frame: framing, grade, title and captions. Shared by preview and export. */
export function drawFrame(ctx: CanvasRenderingContext2D, source: CanvasImageSource, srcW: number, srcH: number, outW: number, outH: number, o: FrameOptions) {
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, outW, outH)
  const filter = canvasFilterSupported ? o.grade.filter : 'none'
  const targetRatio = outW / outH
  const sameShape = Math.abs(targetRatio - srcW / srcH) < 0.02
  if (o.fit === 'blur' && !sameShape) {
    const bg = coverRect(srcW, srcH, targetRatio, 1.1, 0)
    if (canvasFilterSupported) ctx.filter = `${filter === 'none' ? '' : `${filter} `}blur(${Math.round(Math.max(outW, outH) * 0.02)}px) brightness(0.62)`
    ctx.drawImage(source, bg.x, bg.y, bg.w, bg.h, 0, 0, outW, outH)
    if (!canvasFilterSupported) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)'
      ctx.fillRect(0, 0, outW, outH)
    }
    ctx.filter = filter
    const scale = Math.min(outW / srcW, outH / srcH) * o.zoom
    const w = srcW * scale
    const h = srcH * scale
    ctx.drawImage(source, 0, 0, srcW, srcH, (outW - w) / 2, (outH - h) / 2, w, h)
  } else {
    const r = coverRect(srcW, srcH, targetRatio, o.zoom, o.focusX)
    ctx.filter = filter
    ctx.drawImage(source, r.x, r.y, r.w, r.h, 0, 0, outW, outH)
  }
  ctx.filter = 'none'
  for (const tint of o.grade.tints) {
    ctx.globalCompositeOperation = 'soft-light'
    ctx.globalAlpha = tint.alpha
    ctx.fillStyle = tint.color
    ctx.fillRect(0, 0, outW, outH)
  }
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  if (o.grade.vignette > 0) {
    const gradient = ctx.createRadialGradient(outW / 2, outH / 2, Math.min(outW, outH) * 0.35, outW / 2, outH / 2, Math.hypot(outW, outH) / 2)
    gradient.addColorStop(0, 'rgba(0,0,0,0)')
    gradient.addColorStop(1, `rgba(0,0,0,${o.grade.vignette})`)
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, outW, outH)
  }
  if (o.title) drawTitle(ctx, o.title, outW, outH)
  if (o.caption) drawCaption(ctx, o.caption, outW, outH)
  ctx.restore()
}

const FONT_STACK = 'Manrope, "Segoe UI", system-ui, sans-serif'

function wrap<T extends { width: number }>(tokens: T[], space: number, maxWidth: number) {
  const lines: T[][] = []
  let line: T[] = []
  let width = 0
  for (const token of tokens) {
    const added = line.length ? width + space + token.width : token.width
    if (line.length && added > maxWidth) {
      lines.push(line)
      line = [token]
      width = token.width
    } else {
      line.push(token)
      width = added
    }
  }
  if (line.length) lines.push(line)
  return lines
}

function drawCaption(ctx: CanvasRenderingContext2D, caption: CaptionFrame, W: number, H: number) {
  const clean = caption.style === 'clean'
  const size = Math.round(Math.min(W, H) * (clean ? 0.05 : 0.07))
  ctx.font = `${clean ? 700 : 800} ${size}px ${FONT_STACK}`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.lineJoin = 'round'
  const tokens = caption.words.map((word) => {
    const text = clean ? word.text : word.text.toUpperCase()
    return { text, active: word.active, width: ctx.measureText(text).width }
  })
  const space = ctx.measureText(' ').width
  const lines = wrap(tokens, space, W * 0.84)
  const lineHeight = size * 1.25
  let y = H * caption.position - ((lines.length - 1) * lineHeight) / 2
  for (const line of lines) {
    const width = line.reduce((sum, token) => sum + token.width, 0) + space * (line.length - 1)
    let x = (W - width) / 2
    if (clean) {
      const padX = size * 0.45
      const padY = size * 0.28
      ctx.fillStyle = 'rgba(12,12,14,0.72)'
      roundedRect(ctx, x - padX, y - size / 2 - padY, width + padX * 2, size + padY * 2, size * 0.25)
      ctx.fill()
    }
    for (const token of line) {
      if (caption.style === 'highlight' && token.active) {
        const pad = size * 0.18
        ctx.fillStyle = '#7c4dff'
        roundedRect(ctx, x - pad, y - size * 0.62, token.width + pad * 2, size * 1.24, size * 0.22)
        ctx.fill()
      }
      if (!clean) {
        ctx.shadowColor = 'rgba(0,0,0,0.45)'
        ctx.shadowBlur = size * 0.25
        ctx.shadowOffsetY = size * 0.06
        ctx.lineWidth = Math.max(2, size * 0.16)
        ctx.strokeStyle = 'rgba(0,0,0,0.92)'
        ctx.strokeText(token.text, x, y)
        ctx.shadowColor = 'transparent'
      }
      ctx.fillStyle = caption.style === 'bold' && token.active ? '#ffe14d' : '#ffffff'
      ctx.fillText(token.text, x, y)
      x += token.width + space
    }
    y += lineHeight
  }
}

function drawTitle(ctx: CanvasRenderingContext2D, title: TitleFrame, W: number, H: number) {
  const appear = clamp(title.elapsed / 0.35, 0, 1)
  const vanish = clamp((title.duration - title.elapsed) / 0.3, 0, 1)
  const alpha = Math.min(appear, vanish)
  if (alpha <= 0) return
  const scale = 0.88 + 0.12 * (1 - (1 - appear) ** 3)
  const size = Math.round(Math.min(W, H) * 0.062)
  ctx.font = `800 ${size}px ${FONT_STACK}`
  const space = ctx.measureText(' ').width
  const tokens = title.text.split(/\s+/).filter(Boolean).map((text) => ({ text, width: ctx.measureText(text).width }))
  const lines = wrap(tokens, space, W * 0.76).map((line) => ({
    text: line.map((token) => token.text).join(' '),
    width: line.reduce((sum, token) => sum + token.width, 0) + space * (line.length - 1),
  }))
  const lineHeight = size * 1.2
  const padX = size * 0.6
  const padY = size * 0.42
  const boxW = Math.max(...lines.map((line) => line.width)) + padX * 2
  const boxH = (lines.length - 1) * lineHeight + size + padY * 2
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.translate(W / 2, H * 0.1 + boxH / 2)
  ctx.scale(scale, scale)
  ctx.shadowColor = 'rgba(0,0,0,0.35)'
  ctx.shadowBlur = size * 0.6
  ctx.shadowOffsetY = size * 0.12
  ctx.fillStyle = '#ffffff'
  roundedRect(ctx, -boxW / 2, -boxH / 2, boxW, boxH, size * 0.32)
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.fillStyle = '#0f0f12'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  lines.forEach((line, index) => ctx.fillText(line.text, 0, -boxH / 2 + padY + size / 2 + index * lineHeight))
  ctx.restore()
}
