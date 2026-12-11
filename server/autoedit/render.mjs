// Executes an EDL with ffmpeg: per-segment conform -> assembly with transitions -> titles, captions, music, loudness.
import { writeFile, mkdir } from 'node:fs/promises'
import { cpus } from 'node:os'
import path from 'node:path'
import { ffmpeg, ensureFont } from './media.mjs'
import { mapLimit } from './nim.mjs'
import { learnedLookFilters } from '../learning/store.mjs'

const FPS = 30
const PRESET = process.env.AUTOEDIT_X264_PRESET || 'fast'
let VCODEC = process.env.AUTOEDIT_VCODEC || 'auto'
let codecProbe = null

/** Use NVENC automatically when an NVIDIA GPU is usable, else libx264. */
function detectEncoder() {
  if (VCODEC !== 'auto') return Promise.resolve(VCODEC)
  codecProbe ??= ffmpeg(['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=256x256:d=0.2', '-c:v', 'h264_nvenc', '-f', 'null', '-'])
    .then(() => 'h264_nvenc')
    .catch(() => 'libx264')
    .then((codec) => (VCODEC = codec))
  return codecProbe
}
const round = (value, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits

export function canvasSize(aspect, clips) {
  switch (aspect) {
    case '9:16':
      return [1080, 1920]
    case '1:1':
      return [1080, 1080]
    case '4:5':
      return [1080, 1350]
    case '16:9':
      return [1920, 1080]
    default: {
      const first = clips.find((clip) => clip.kind === 'video') ?? clips.find((clip) => clip.kind === 'image')
      if (!first?.width) return [1920, 1080]
      const scale = Math.min(1, 1920 / Math.max(first.width, first.height))
      return [Math.round((first.width * scale) / 2) * 2, Math.round((first.height * scale) / 2) * 2]
    }
  }
}

// Color looks use only YUV-domain filters (eq, lutyuv): RGB filters such as colorbalance/curves/lut3d
// force a per-frame RGB conversion and were 3-4x slower in benchmarks. In lutyuv, u = blue<->yellow
// and v = red<->cyan, so warm = less u / more v. Vignettes are applied once, in the final pass.
const LOOK_FILTERS = {
  original: '',
  enhance: 'eq=contrast=1.05:saturation=1.12:gamma=1.02',
  cinematic: 'eq=contrast=1.1:saturation=0.9:gamma=0.97,lutyuv=u=clipval+3:v=clipval+2',
  'teal-orange': 'eq=contrast=1.12:saturation=1.15:gamma=0.98,lutyuv=u=clipval+4:v=clipval+5',
  film: 'eq=contrast=1.06:saturation=0.86:gamma=1.02,lutyuv=y=val*0.93+16:u=clipval-2:v=clipval+3,noise=c0s=5:c0f=t',
  warm: 'eq=saturation=1.08:gamma=1.02,lutyuv=u=clipval-6:v=clipval+6',
  cool: 'eq=saturation=0.96,lutyuv=u=clipval+7:v=clipval-4',
  vintage: 'eq=contrast=0.95:saturation=0.72,lutyuv=y=val*0.9+20:u=clipval-9:v=clipval+6,noise=c0s=7:c0f=t',
  mono: 'lutyuv=u=128:v=128,eq=contrast=1.12',
  vibrant: 'eq=saturation=1.35:contrast=1.06',
  moody: 'eq=brightness=-0.04:contrast=1.12:saturation=0.78,lutyuv=u=clipval+5:v=clipval-1',
}
const VIGNETTE = { cinematic: 0.45, 'teal-orange': 0.35, film: 0.5, vintage: 0.6, moody: 0.6 }

function atempoChain(speed) {
  const parts = []
  let remaining = speed
  while (remaining > 2) {
    parts.push('atempo=2')
    remaining /= 2
  }
  while (remaining < 0.5) {
    parts.push('atempo=0.5')
    remaining /= 0.5
  }
  if (Math.abs(remaining - 1) > 0.001) parts.push(`atempo=${round(remaining, 4)}`)
  return parts
}

function motionFilter(motion, W, H, D) {
  const d = Math.max(0.1, D)
  switch (motion) {
    case 'push-in':
      return `scale=w='trunc(${W}*(1+0.1*t/${d})/2)*2':h=-2:eval=frame,crop=${W}:${H}`
    case 'pull-out':
      return `scale=w='trunc(${W}*(1.1-0.1*t/${d})/2)*2':h=-2:eval=frame,crop=${W}:${H}`
    case 'pan-left':
      return `scale=${Math.round((W * 1.12) / 2) * 2}:-2,crop=${W}:${H}:x='(in_w-out_w)*(1-t/${d})':y='(in_h-out_h)/2'`
    case 'pan-right':
      return `scale=${Math.round((W * 1.12) / 2) * 2}:-2,crop=${W}:${H}:x='(in_w-out_w)*t/${d}':y='(in_h-out_h)/2'`
    default:
      return ''
  }
}

async function renderSegment({ segment, clip, index, W, H, edl, runDir, signal }) {
  const out = `seg_${String(index).padStart(3, '0')}.mp4`
  const srcDur = segment.end - segment.start
  const D = round(srcDur / segment.speed)
  const args = ['-y', '-v', 'error']
  if (clip.kind === 'image') args.push('-loop', '1', '-framerate', String(FPS), '-t', String(D + 0.5), '-i', clip.file)
  else args.push('-ss', String(segment.start), '-t', String(srcDur + 0.05), '-i', clip.file)
  const useClipAudio = clip.kind === 'video' && clip.hasAudio && segment.audio === 'keep' && segment.volume > 0
  if (!useClipAudio) args.push('-f', 'lavfi', '-t', String(D + 0.5), '-i', 'anullsrc=r=48000:cl=stereo')

  const pre = [`setpts=(PTS-STARTPTS)/${segment.speed}`, `fps=${FPS}`]
  const fill = `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H}`
  const motion = motionFilter(segment.motion, W, H, D)
  // Learned looks (server/learning) were tested with FFmpeg before they were stored.
  const look = LOOK_FILTERS[edl.look] ?? learnedLookFilters()[edl.look] ?? ''
  const post = [motion, look, 'format=yuv420p', 'setsar=1', `tpad=stop_mode=clone:stop_duration=1`].filter(Boolean).join(',')
  let graph
  if (edl.format.fit === 'blur' && clip.width && clip.height && Math.abs(clip.width / clip.height - W / H) > 0.05) {
    graph = `[0:v]${pre.join(',')},split=2[a][b];[a]scale=${Math.round(W / 4)}:${Math.round(H / 4)}:force_original_aspect_ratio=increase,crop=${Math.round(W / 4)}:${Math.round(H / 4)},boxblur=10:2,scale=${W}:${H},eq=brightness=-0.08:saturation=0.8[bg];[b]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,${post}[v]`
  } else {
    graph = `[0:v]${pre.join(',')},${fill},${post}[v]`
  }

  const audio = []
  if (useClipAudio) {
    audio.push('asetpts=PTS-STARTPTS', 'aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo', ...atempoChain(segment.speed))
    if (edl.audio.enhanceSpeech && clip.transcript?.length) audio.push('highpass=f=80', 'afftdn=nf=-25', 'acompressor=threshold=-20dB:ratio=3:attack=5:release=120:makeup=2')
    if (Math.abs(segment.volume - 1) > 0.001) audio.push(`volume=${segment.volume}`)
    audio.push('apad', `atrim=0:${D}`, 'afade=t=in:d=0.02', `afade=t=out:st=${round(Math.max(0, D - 0.03))}:d=0.03`)
    graph += `;[0:a]${audio.join(',')}[a]`
  } else {
    graph += `;[1:a]atrim=0:${D},asetpts=PTS-STARTPTS[a]`
  }
  args.push('-filter_complex', graph, '-map', '[v]', '-map', '[a]', '-t', String(D), '-r', String(FPS))
  args.push(...videoEncoder(true), '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', out)
  await ffmpeg(args, { cwd: runDir, signal })
  return { file: out, duration: D }
}

function videoEncoder(intermediate) {
  if (VCODEC === 'h264_nvenc') return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', intermediate ? '18' : '21', '-pix_fmt', 'yuv420p']
  // Intermediates are re-encoded in the final pass: favour speed (ultrafast) with a low CRF to stay near-lossless.
  return ['-c:v', 'libx264', '-preset', intermediate ? 'ultrafast' : PRESET, '-crf', intermediate ? '14' : '19', '-pix_fmt', 'yuv420p']
}

/** Output-timeline start time of each segment (transitions overlap neighbours). */
export function segmentStarts(edl) {
  const starts = []
  let cursor = 0
  edl.segments.forEach((segment, i) => {
    if (i > 0 && segment.transition !== 'cut') cursor -= segment.transitionDuration
    starts.push(cursor)
    cursor += (segment.end - segment.start) / segment.speed
  })
  return starts
}

/** Words that are audible in the edit, mapped to output time. */
export function timelineWords(edl, clipsById) {
  const starts = segmentStarts(edl)
  const words = []
  edl.segments.forEach((segment, i) => {
    const clip = clipsById.get(segment.clip)
    if (segment.audio !== 'keep' || !clip?.words?.length) return
    for (const word of clip.words) {
      const mid = (word.start + word.end) / 2
      if (mid < segment.start || mid > segment.end) continue
      const start = starts[i] + (Math.max(word.start, segment.start) - segment.start) / segment.speed
      const end = starts[i] + (Math.min(word.end, segment.end) - segment.start) / segment.speed
      words.push({ word: word.word, start: round(start), end: round(Math.max(end, start + 0.08)) })
    }
  })
  return words.sort((a, b) => a.start - b.start)
}

function groupWords(words, style) {
  const maxWords = style === 'bold' ? 3 : style === 'highlight' ? 4 : 8
  const maxChars = style === 'clean' ? 42 : 22
  const groups = []
  let current = []
  for (const word of words) {
    const last = current[current.length - 1]
    const chars = current.reduce((sum, w) => sum + w.word.length + 1, 0) + word.word.length
    if (current.length && (current.length >= maxWords || chars > maxChars || word.start - last.end > 0.6)) {
      groups.push(current)
      current = []
    }
    current.push(word)
    if (/[.!?,;:]$/.test(word.word) && style !== 'clean') {
      groups.push(current)
      current = []
    }
  }
  if (current.length) groups.push(current)
  return groups
}

const assTime = (t) => {
  const cs = Math.max(0, Math.round(t * 100))
  const h = Math.floor(cs / 360000)
  const m = Math.floor((cs % 360000) / 6000)
  const s = Math.floor((cs % 6000) / 100)
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`
}
const srtTime = (t) => assTime(t).replace(/^(\d):/, '0$1:').replace('.', ',') + '0'
const assEscape = (text) => text.replace(/\\/g, '/').replace(/[{}]/g, '').replace(/\n/g, '\\N')

export function buildCaptions(words, style, W, H, family) {
  const groups = groupWords(words, style)
  const base = Math.min(W, H)
  const portrait = H > W
  const size = Math.round(base * (style === 'clean' ? 0.05 : style === 'highlight' ? 0.068 : 0.078))
  const marginV = Math.round(H * (portrait ? 0.2 : 0.09))
  const styleLine =
    style === 'clean'
      ? `Style: Default,${family},${size},&H00FFFFFF,&H00FFFFFF,&H64000000,&H64000000,0,0,0,0,100,100,0,0,3,${Math.round(size * 0.35)},0,2,60,60,${marginV},1`
      : `Style: Default,${family},${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,${Math.max(3, Math.round(size * 0.09))},${Math.round(size * 0.04)},2,60,60,${marginV},1`
  const header = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n${styleLine}\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`
  const events = []
  const srt = []
  groups.forEach((group, gi) => {
    const next = groups[gi + 1]
    const start = group[0].start
    const end = Math.min(group[group.length - 1].end + 0.25, next ? next[0].start : Infinity)
    const text = group.map((w) => w.word).join(' ')
    srt.push(`${srt.length + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${text}\n`)
    const display = (w) => (style === 'bold' ? w.word.toUpperCase() : w.word)
    if (style === 'highlight') {
      group.forEach((word, wi) => {
        const wStart = wi === 0 ? start : word.start
        const wEnd = wi === group.length - 1 ? end : group[wi + 1].start
        const line = group.map((w, k) => (k === wi ? `{\\c&H0000E5FF&\\fscx108\\fscy108}${assEscape(display(w))}{\\r}` : assEscape(display(w)))).join(' ')
        events.push(`Dialogue: 0,${assTime(wStart)},${assTime(wEnd)},Default,,0,0,0,,${line}`)
      })
    } else {
      const pop = style === 'bold' ? '{\\fscx85\\fscy85\\t(0,90,\\fscx100\\fscy100)}' : ''
      events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,${pop}${assEscape(group.map(display).join(' '))}`)
    }
  })
  return { ass: header + events.join('\n') + '\n', srt: srt.join('\n') }
}

function wrapText(text, maxChars) {
  const words = text.split(/\s+/)
  const lines = []
  let line = ''
  for (const word of words) {
    if (line && (line + ' ' + word).length > maxChars) {
      lines.push(line)
      line = word
    } else line = line ? `${line} ${word}` : word
  }
  if (line) lines.push(line)
  return lines.join('\n')
}

async function textFilters(edl, W, H, runDir, hasFont) {
  if (!hasFont || !edl.texts.length) return []
  const base = Math.min(W, H)
  const filters = []
  for (const [i, text] of edl.texts.entries()) {
    const { start: S, end: E } = text
    const fadeIn = Math.min(0.3, (E - S) / 3)
    const alpha = `if(lt(t,${S + fadeIn}),(t-${S})/${fadeIn},if(gt(t,${E - fadeIn}),(${E}-t)/${fadeIn},1))`
    const sizes = { title: 0.085, 'lower-third': 0.045, callout: 0.06, 'end-card': 0.08 }
    const size = Math.round(base * sizes[text.style])
    const maxChars = Math.max(10, Math.floor((W * 0.86) / (size * 0.55)))
    const file = `text_${i}.txt`
    await writeFile(path.join(runDir, file), wrapText(text.text, maxChars), 'utf8')
    const y = { top: `h*0.1`, center: `(h-text_h)/2`, bottom: `h*0.8-text_h` }[text.position]
    const enable = `enable='between(t,${S},${E})'`
    let style
    if (text.style === 'lower-third') {
      style = `x=w*0.06:y=${text.position === 'top' ? 'h*0.08' : 'h*0.82-text_h'}:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=${Math.round(size * 0.45)}`
    } else if (text.style === 'callout') {
      style = `x=(w-text_w)/2:y=${y}:fontcolor=white:box=1:boxcolor=0x7c3aed@0.88:boxborderw=${Math.round(size * 0.4)}`
    } else {
      style = `x=(w-text_w)/2:y=${y}:fontcolor=white:borderw=${Math.max(2, Math.round(size * 0.06))}:bordercolor=black@0.55:shadowx=0:shadowy=${Math.round(size * 0.05)}:shadowcolor=black@0.5`
    }
    if (text.style === 'end-card') filters.push(`drawbox=x=0:y=0:w=iw:h=ih:color=black@0.55:t=fill:${enable}`)
    filters.push(`drawtext=fontfile=fonts/font.ttf:textfile=${file}:fontsize=${size}:line_spacing=${Math.round(size * 0.2)}:text_align=C:${style}:alpha='${alpha}':${enable}`)
  }
  return filters
}

/**
 * Render an EDL. Returns { file, srt, duration }.
 * clipsById: Map of clip analysis (with absolute .file paths).
 */
export async function renderEdl({ edl, clipsById, runDir, signal, onProgress = () => {}, log = () => {} }) {
  await mkdir(runDir, { recursive: true })
  const clips = [...clipsById.values()]
  const [W, H] = canvasSize(edl.format.aspect, clips)
  const family = ensureFont(runDir)
  await detectEncoder()
  const concurrency = Math.max(1, Math.min(4, Math.floor(cpus().length / 2)))

  log(`Rendering ${edl.segments.length} segments at ${W}x${H}`)
  let done = 0
  const segments = await mapLimit(edl.segments, concurrency, async (segment, index) => {
    const result = await renderSegment({ segment, clip: clipsById.get(segment.clip), index, W, H, edl, runDir, signal })
    done++
    onProgress(0.75 * (done / edl.segments.length))
    return result
  })

  // ---- assembly graph
  const inputs = []
  for (const segment of segments) inputs.push('-i', segment.file)
  const parts = []
  const groups = []
  edl.segments.forEach((segment, i) => {
    if (i === 0 || segment.transition !== 'cut') groups.push({ items: [i], transition: segment.transition, td: segment.transitionDuration })
    else groups[groups.length - 1].items.push(i)
  })
  let label = 0
  const next = (prefix) => `${prefix}${label++}`
  // Normalise timebases so concat and xfade outputs can be chained.
  segments.forEach((_, i) => {
    parts.push(`[${i}:v]settb=AVTB,setpts=PTS-STARTPTS[n${i}v]`)
    parts.push(`[${i}:a]aresample=48000,asetpts=PTS-STARTPTS[n${i}a]`)
  })
  const groupOut = groups.map((group) => {
    const duration = group.items.reduce((sum, i) => sum + segments[i].duration, 0)
    if (group.items.length === 1) return { v: `n${group.items[0]}v`, a: `n${group.items[0]}a`, duration }
    const v = next('gv')
    const a = next('ga')
    const cv = next('cv')
    parts.push(`${group.items.map((i) => `[n${i}v][n${i}a]`).join('')}concat=n=${group.items.length}:v=1:a=1[${cv}][${a}]`)
    parts.push(`[${cv}]settb=AVTB[${v}]`)
    return { v, a, duration }
  })
  let accV = groupOut[0].v
  let accA = groupOut[0].a
  let total = groupOut[0].duration
  for (let g = 1; g < groups.length; g++) {
    const td = groups[g].td
    const v = next('xv')
    const a = next('xa')
    parts.push(`[${accV}][${groupOut[g].v}]xfade=transition=${groups[g].transition}:duration=${td}:offset=${round(total - td)}[${v}]`)
    parts.push(`[${accA}][${groupOut[g].a}]acrossfade=d=${td}:c1=tri:c2=tri[${a}]`)
    accV = v
    accA = a
    total += groupOut[g].duration - td
  }
  total = round(total)

  // ---- video finishing: texts, captions, fades
  const vf = []
  const musicClip = edl.music ? clipsById.get(edl.music.clip) : null
  let videoIn = accV
  if (VIGNETTE[edl.look]) {
    // One pre-rendered alpha mask, overlaid once on the whole timeline (much cheaper than the vignette filter).
    const strength = VIGNETTE[edl.look]
    await ffmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=black:s=${W}x${H},format=rgba,geq=r=0:g=0:b=0:a='255*${strength}*pow(clip((hypot(X-W/2,Y-H/2)/hypot(W/2,H/2)-0.4)/0.6,0,1),1.5)'`, '-frames:v', '1', 'vignette.png'], { cwd: runDir, signal })
    const vi = segments.length + (musicClip ? 1 : 0)
    parts.push(`[${vi}:v]format=yuva420p[vigm]`, `[${accV}][vigm]overlay=0:0:shortest=1:format=yuv420[vig]`)
    videoIn = 'vig'
  }
  vf.push(...(await textFilters(edl, W, H, runDir, Boolean(family))))
  let srt = ''
  if (edl.captions.enabled) {
    const words = timelineWords(edl, clipsById)
    if (words.length) {
      const captions = buildCaptions(words, edl.captions.style, W, H, family ?? 'Arial')
      await writeFile(path.join(runDir, 'captions.ass'), captions.ass, 'utf8')
      srt = captions.srt
      vf.push(`subtitles=captions.ass${family ? ':fontsdir=fonts' : ''}`)
    } else log('Captions were requested but no speech was found in the selected segments.')
  }
  if (edl.fadeIn) vf.push('fade=t=in:st=0:d=0.5')
  if (edl.fadeOut) vf.push(`fade=t=out:st=${round(Math.max(0, total - 0.8))}:d=0.8`)
  vf.push('format=yuv420p')
  parts.push(`[${videoIn}]${vf.join(',')}[vout]`)

  // ---- audio finishing: music bed, ducking, loudness
  const music = musicClip
  let audioLabel = accA
  if (music) {
    inputs.push('-stream_loop', '-1', '-ss', String(edl.music.offset ?? 0), '-i', music.file)
    const mi = segments.length
    parts.push(`[${mi}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${total},asetpts=PTS-STARTPTS,volume=${edl.music.volume},afade=t=in:d=0.8,afade=t=out:st=${round(Math.max(0, total - 2.5))}:d=2.5[mus]`)
    if (edl.music.duck) {
      parts.push(`[${audioLabel}]asplit=2[sp][sc]`)
      parts.push(`[mus][sc]sidechaincompress=threshold=0.015:ratio=10:attack=20:release=400:makeup=1[duck]`)
      parts.push(`[sp][duck]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]`)
    } else {
      parts.push(`[${audioLabel}][mus]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]`)
    }
    audioLabel = 'mixed'
  }
  if (videoIn === 'vig') inputs.push('-loop', '1', '-i', 'vignette.png')
  const af = []
  if (edl.audio.normalize) af.push(`loudnorm=I=${edl.audio.loudness}:TP=-1.5:LRA=11`, 'aresample=48000')
  if (edl.fadeIn) af.push('afade=t=in:d=0.3')
  if (edl.fadeOut) af.push(`afade=t=out:st=${round(Math.max(0, total - 0.8))}:d=0.8`)
  parts.push(`[${audioLabel}]${af.length ? af.join(',') : 'anull'}[aout]`)

  log(`Assembling ${total.toFixed(1)}s master with transitions, ${edl.captions.enabled ? 'captions, ' : ''}${music ? 'music, ' : ''}loudness normalisation`)
  const output = 'final.mp4'
  await ffmpeg(
    ['-y', '-v', 'info', '-stats', ...inputs, '-filter_complex', parts.join(';'), '-map', '[vout]', '-map', '[aout]', '-t', String(total), '-r', String(FPS), ...videoEncoder(false), '-profile:v', 'high', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', output],
    {
      cwd: runDir,
      signal,
      onStderr: (text) => {
        const match = text.match(/time=(\d+):(\d+):([\d.]+)/)
        if (match) onProgress(0.75 + 0.24 * Math.min(1, (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) / total))
      },
    },
  )
  await ffmpeg(['-y', '-v', 'error', '-ss', String(Math.min(1, total / 3)), '-i', output, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', 'poster.jpg'], { cwd: runDir, signal })
  if (srt) await writeFile(path.join(runDir, 'captions.srt'), srt, 'utf8')
  onProgress(1)
  return { file: output, srt: srt ? 'captions.srt' : null, poster: 'poster.jpg', duration: total, width: W, height: H }
}
