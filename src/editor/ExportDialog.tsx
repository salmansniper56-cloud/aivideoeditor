import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { prettifyName } from '../lib/agent'
import { canExportVideo, pickVideoMime, type ExportResult } from '../lib/exporter'
import { outputSize } from '../lib/renderer'
import { formatBytes, formatDuration, totalDuration } from '../lib/time'
import type { EditState, MediaInfo, Quality } from '../lib/types'

type Phase = 'setup' | 'rendering' | 'done' | 'error'

interface ExportDialogProps {
  media: MediaInfo
  edit: EditState
  quality: Quality
  onQuality: (quality: Quality) => void
  onClose: () => void
  render: (quality: Quality, signal: AbortSignal, onProgress: (fraction: number) => void, onPaused: (paused: boolean) => void) => Promise<ExportResult>
}

const QUALITY_LABELS: Record<Quality, { name: string; note: string }> = {
  draft: { name: 'Draft', note: 'Fast to share' },
  hd: { name: 'HD', note: 'Best for social' },
  ultra: { name: 'Ultra', note: 'Up to 4K' },
}

export default function ExportDialog({ media, edit, quality, onQuality, onClose, render }: ExportDialogProps) {
  const [phase, setPhase] = useState<Phase>('setup')
  const [progress, setProgress] = useState(0)
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<(ExportResult & { url: string; name: string }) | null>(null)
  const controller = useRef<AbortController | null>(null)
  const isVideo = media.kind === 'video'
  const duration = isVideo ? totalDuration(edit.segments) / edit.speed : 0
  const size = outputSize(edit.aspect, media.width, media.height, quality)
  const format = isVideo ? (pickVideoMime(true).includes('mp4') ? 'MP4' : 'WebM') : 'PNG'
  const bitrate = Math.min(20_000_000, Math.max(2_500_000, Math.round(size.width * size.height * 30 * 0.11))) + 160_000
  const supported = !isVideo || canExportVideo()

  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => () => void (result && URL.revokeObjectURL(result.url)), [result])

  const download = (target: { url: string; name: string }) => {
    const link = document.createElement('a')
    link.href = target.url
    link.download = target.name
    link.click()
  }

  const start = async () => {
    controller.current = new AbortController()
    setPhase('rendering')
    setProgress(0)
    setPaused(false)
    try {
      const output = await render(quality, controller.current.signal, setProgress, setPaused)
      const named = { ...output, url: URL.createObjectURL(output.blob), name: `${prettifyName(media.name).replace(/\s+/g, '-').toLowerCase() || 'framecut'}-framecut.${output.extension}` }
      setResult(named)
      setPhase('done')
      download(named)
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') {
        setPhase('setup')
        return
      }
      setError(caught instanceof Error ? caught.message : 'Export failed')
      setPhase('error')
    }
  }

  const share = async () => {
    if (!result) return
    const file = new File([result.blob], result.name, { type: result.mimeType })
    try {
      await navigator.share({ files: [file], title: 'Made with FrameCut' })
    } catch {
      // The user dismissed the share sheet.
    }
  }
  const canShare = !!result && typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([result.blob], result.name, { type: result.mimeType })] })

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && phase !== 'rendering' && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="export-title">
        <header className="modal-head">
          <div>
            <h2 id="export-title">{phase === 'done' ? 'Your export is ready' : 'Export'}</h2>
            <p>{isVideo ? `${formatDuration(duration)} · ${format} · ${size.width}×${size.height}` : `${format} · ${size.width}×${size.height}`}</p>
          </div>
          <button className="icon-button" title="Close" onClick={() => (phase === 'rendering' ? controller.current?.abort() : onClose())}>
            <Icon name="x" />
          </button>
        </header>

        {phase === 'setup' && (
          <>
            <div className="quality-options">
              {(Object.keys(QUALITY_LABELS) as Quality[]).map((option) => {
                const dims = outputSize(edit.aspect, media.width, media.height, option)
                return (
                  <button key={option} className={quality === option ? 'on' : undefined} onClick={() => onQuality(option)}>
                    <b>{QUALITY_LABELS[option].name}</b>
                    <span>
                      {dims.width}×{dims.height}
                    </span>
                    <small>{QUALITY_LABELS[option].note}</small>
                  </button>
                )
              })}
            </div>
            <dl className="export-facts">
              <div>
                <dt>Format</dt>
                <dd>{format}</dd>
              </div>
              {isVideo && (
                <div>
                  <dt>Estimated size</dt>
                  <dd>~{formatBytes((bitrate * duration) / 8)}</dd>
                </div>
              )}
              <div>
                <dt>Processing</dt>
                <dd>On this device</dd>
              </div>
            </dl>
            {isVideo && <p className="modal-note">Rendering plays your edit in real time (about {formatDuration(duration)}). Keep this tab open — it pauses automatically if you switch away.</p>}
            {!supported && <p className="modal-warning">This browser can’t record video. Use a recent version of Chrome, Edge, Firefox or Safari.</p>}
            <footer className="modal-actions">
              <button className="ghost-button" onClick={onClose}>
                Cancel
              </button>
              <button className="primary-button" disabled={!supported} onClick={start}>
                <Icon name="download" size={15} />
                Export {isVideo ? 'video' : 'image'}
              </button>
            </footer>
          </>
        )}

        {phase === 'rendering' && (
          <div className="render-state">
            <div className="render-ring" style={{ ['--progress' as string]: `${Math.round(progress * 360)}deg` }}>
              <b>{Math.round(progress * 100)}%</b>
            </div>
            <p className="render-label">{paused ? 'Paused while this tab is in the background' : isVideo ? `Rendering · about ${formatDuration(Math.max(0, (1 - progress) * duration))} left` : 'Rendering image'}</p>
            <div className="progress-bar">
              <span style={{ width: `${progress * 100}%` }} />
            </div>
            <button className="ghost-button" onClick={() => controller.current?.abort()}>
              Cancel export
            </button>
          </div>
        )}

        {phase === 'done' && result && (
          <div className="render-state">
            <span className="done-mark">
              <Icon name="check" size={26} />
            </span>
            <p className="render-label">
              <b>{result.name}</b> · {formatBytes(result.blob.size)}
            </p>
            <footer className="modal-actions centered">
              {canShare && (
                <button className="ghost-button" onClick={share}>
                  <Icon name="share" size={15} />
                  Share
                </button>
              )}
              <button className="ghost-button" onClick={() => download(result)}>
                <Icon name="download" size={15} />
                Download again
              </button>
              <button className="primary-button" onClick={onClose}>
                Back to editing
              </button>
            </footer>
          </div>
        )}

        {phase === 'error' && (
          <div className="render-state">
            <span className="done-mark error">
              <Icon name="alert" size={26} />
            </span>
            <p className="render-label">{error}</p>
            <footer className="modal-actions centered">
              <button className="ghost-button" onClick={onClose}>
                Close
              </button>
              <button className="primary-button" onClick={start}>
                Try again
              </button>
            </footer>
          </div>
        )}
      </div>
    </div>
  )
}
