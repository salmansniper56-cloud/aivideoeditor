import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { Icon, type IconName } from '../components/Icon'
import {
  cancelJob,
  createProject,
  deleteClip,
  fileUrl,
  getProject,
  getStatus,
  importStock,
  runEdit,
  searchStock,
  uploadClip,
  type Aspect,
  type CaptionMode,
  type Edl,
  type PipelineStatus,
  type Project,
  type StockAsset,
  type ServerClip,
} from './api'
import './autoedit.css'

const STORAGE_KEY = 'framecut.autoedit.project'
const ACCEPT = 'video/*,image/*,audio/*,.mkv,.mts,.m2ts'

const PRESETS = [
  { label: 'Viral reel', prompt: 'Make a 30s high-energy vertical reel for Instagram with music-synced cuts, bold captions and a hook title' },
  { label: 'Cinematic travel film', prompt: 'Edit a cinematic travel film: best shots only, slow dissolves, warm film look, music bed, about 60 seconds' },
  { label: 'YouTube vlog', prompt: 'YouTube vlog: keep the story in chronological order, remove pauses and bad takes, clean captions, 16:9' },
  { label: 'Product promo', prompt: 'Product promo ad: strongest shots first, punchy cuts, title and an end card saying "Shop now", square format' },
  { label: 'Event highlights', prompt: 'Wedding / event highlight film: emotional pacing, dissolves on key moments, moody grade, music' },
  { label: 'Tutorial', prompt: 'Tutorial: keep every spoken step, cut dead air, add a lower-third for each step, clean captions' },
]

const ASPECTS: { value: Aspect; label: string }[] = [
  { value: 'auto', label: 'AI decides' },
  { value: '9:16', label: '9:16 Reels' },
  { value: '16:9', label: '16:9 YouTube' },
  { value: '1:1', label: '1:1 Square' },
  { value: '4:5', label: '4:5 Feed' },
]
const LENGTHS: { value: number | null; label: string }[] = [
  { value: null, label: 'Auto' },
  { value: 15, label: '15s' },
  { value: 30, label: '30s' },
  { value: 60, label: '60s' },
  { value: 90, label: '90s' },
  { value: 180, label: '3 min' },
]
const CAPTIONS: { value: CaptionMode; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
]

const CLIP_COLORS = ['#8b5cf6', '#22d3ee', '#f59e0b', '#10b981', '#f43f5e', '#3b82f6', '#eab308', '#ec4899', '#14b8a6', '#a3e635']

interface PendingUpload {
  key: string
  file: File
  url: string
  progress: number
  error?: string
}

const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds)) return '–'
  const m = Math.floor(seconds / 60)
  const s = seconds - m * 60
  return m ? `${m}:${s.toFixed(0).padStart(2, '0')}` : `${s.toFixed(1)}s`
}
const formatSize = (bytes: number) => (bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes > 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`)
const shortModel = (id: string) => id.split('/').pop() ?? id

function kindIcon(kind?: string, name?: string): IconName {
  if (kind === 'image' || /\.(jpe?g|png|webp|bmp|heic)$/i.test(name ?? '')) return 'image'
  if (kind === 'audio' || /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(name ?? '')) return 'audioLines'
  return 'video'
}

export default function AutoEditStudio({ onExit }: { onExit: () => void }) {
  const [status, setStatus] = useState<PipelineStatus | null>(null)
  const [statusError, setStatusError] = useState('')
  const [project, setProject] = useState<Project | null>(null)
  const [pending, setPending] = useState<PendingUpload[]>([])
  const [localPreview, setLocalPreview] = useState<Record<string, string>>({})
  const [prompt, setPrompt] = useState('')
  const [refine, setRefine] = useState('')
  const [aspect, setAspect] = useState<Aspect>('auto')
  const [length, setLength] = useState<number | null>(null)
  const [captions, setCaptions] = useState<CaptionMode>('auto')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stockQuery, setStockQuery] = useState('')
  const [stockKind, setStockKind] = useState<StockAsset['kind']>('video')
  const [stockResults, setStockResults] = useState<StockAsset[]>([])
  const [stockBusy, setStockBusy] = useState(false)
  const [stockImporting, setStockImporting] = useState('')
  const [stockError, setStockError] = useState('')
  const [stockSearched, setStockSearched] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [viewRun, setViewRun] = useState<string | null>(null)
  const [resuming, setResuming] = useState(() => Boolean(localStorage.getItem(STORAGE_KEY)))
  const input = useRef<HTMLInputElement>(null)
  const projectRef = useRef<Project | null>(null)
  projectRef.current = project

  // ---- bootstrap: API status + resume last project
  useEffect(() => {
    getStatus()
      .then(setStatus)
      .catch((e: Error) => setStatusError(e.message))
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved) {
      getProject(saved)
        .then(setProject)
        .catch((e: Error) => {
          // Only forget the project if the server says it no longer exists.
          if (/not found/i.test(e.message)) localStorage.removeItem(STORAGE_KEY)
        })
        .finally(() => setResuming(false))
    }
  }, [])

  // ---- poll while a job runs
  const running = project?.job?.status === 'running'
  useEffect(() => {
    if (!running || !project) return
    const id = project.id
    const timer = window.setInterval(() => {
      getProject(id)
        .then((next) => {
          setProject(next)
          if (next.job?.status !== 'running') setViewRun(null)
        })
        .catch(() => {})
    }, 1200)
    return () => window.clearInterval(timer)
  }, [running, project?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const ensureProject = useCallback(async () => {
    if (projectRef.current) return projectRef.current
    const created = await createProject()
    localStorage.setItem(STORAGE_KEY, created.id)
    setProject(created)
    return created
  }, [])

  const addFiles = (list: FileList | File[]) => {
    const files = Array.from(list).filter((file) => /^(video|image|audio)\//.test(file.type) || /\.(mkv|mts|m2ts|mov|mp4|webm|heic)$/i.test(file.name))
    if (!files.length) {
      setError('Choose video, photo or music files.')
      return
    }
    setError('')
    setPending((current) => [...current, ...files.map((file) => ({ key: `${file.name}-${file.size}-${Math.random()}`, file, url: URL.createObjectURL(file), progress: 0 }))])
  }

  const uploadPending = async (target: Project) => {
    let latest = target
    for (const item of pending) {
      if (item.progress >= 1 && !item.error) continue
      try {
        const uploaded = await uploadClip(target.id, item.file, (fraction) => setPending((list) => list.map((p) => (p.key === item.key ? { ...p, progress: fraction, error: undefined } : p))))
        setLocalPreview((map) => ({ ...map, [uploaded.id]: item.url }))
        setPending((list) => list.filter((p) => p.key !== item.key))
      } catch (e) {
        setPending((list) => list.map((p) => (p.key === item.key ? { ...p, error: (e as Error).message } : p)))
        throw e
      }
    }
    latest = await getProject(target.id)
    setProject(latest)
    return latest
  }

  const start = async (mode: 'new' | 'revise') => {
    const text = mode === 'revise' ? refine.trim() : prompt.trim()
    if (!text) {
      setError(mode === 'revise' ? 'Describe what to change.' : 'Describe the video you want.')
      return
    }
    if (!pending.length && !project?.clips.length) {
      setError('Add at least one video or photo.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const target = await ensureProject()
      await uploadPending(target)
      const next = await runEdit(target.id, { prompt: text, options: { aspect, captions, targetDuration: length }, revise: mode === 'revise' })
      setProject(next)
      setViewRun(null)
      window.scrollTo({ top: 0, behavior: 'smooth' })
      if (mode === 'revise') setRefine('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const removeClip = async (clip: ServerClip) => {
    if (!project) return
    try {
      setProject(await deleteClip(project.id, clip.id))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const searchStockAssets = async () => {
    const query = stockQuery.trim()
    if (!query) {
      setStockError('Describe a shot or enter a search phrase.')
      return
    }
    setStockBusy(true)
    setStockError('')
    setStockSearched(true)
    try {
      const result = await searchStock(query, stockKind)
      setStockResults(result.results)
      if (!result.results.length) setStockError('No matching assets found. Try a shorter or different search.')
    } catch (e) {
      setStockError((e as Error).message)
    } finally {
      setStockBusy(false)
    }
  }

  const addStockAsset = async (asset: StockAsset) => {
    setStockImporting(asset.id)
    setStockError('')
    try {
      const target = await ensureProject()
      setProject(await importStock(target.id, asset))
    } catch (e) {
      setStockError((e as Error).message)
    } finally {
      setStockImporting('')
    }
  }

  const newProject = () => {
    localStorage.removeItem(STORAGE_KEY)
    pending.forEach((p) => URL.revokeObjectURL(p.url))
    setProject(null)
    setPending([])
    setLocalPreview({})
    setPrompt('')
    setRefine('')
    setError('')
    setViewRun(null)
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    if (event.dataTransfer.files.length) addFiles(event.dataTransfer.files)
  }

  const clips = project?.clips ?? []
  const job = project?.job ?? null
  const result = project?.result ?? null
  const shownHistory = viewRun ? project?.history.find((h) => h.runId === viewRun) : null
  const totalItems = clips.length + pending.length
  const canGenerate = !busy && !running && totalItems > 0 && Boolean(prompt.trim()) && status?.configured !== false

  return (
    <div className="ae">
      <header className="ae-top">
        <button className="ae-back" onClick={onExit}>
          <Icon name="arrowLeft" size={16} /> FrameCut
        </button>
        <div className="ae-title">
          <Icon name="wand" size={18} />
          <b>AI Auto Edit</b>
          <span>multi-clip · one prompt</span>
        </div>
        <div className="ae-top-right">
          {status ? (
            <span className={`ae-pill ${status.configured ? 'ok' : 'bad'}`} title={status.configured ? Object.values(status.models).join('\n') : ''}>
              <i /> {status.configured ? 'NVIDIA NIM connected' : 'NVIDIA key missing'}
            </span>
          ) : (
            <span className="ae-pill bad">
              <i /> {statusError ? 'API offline' : 'Connecting…'}
            </span>
          )}
          {project && (
            <button className="ae-ghost" onClick={newProject} disabled={running}>
              <Icon name="plus" size={14} /> New project
            </button>
          )}
        </div>
      </header>

      {(statusError || status?.configured === false) && (
        <div className="ae-banner">
          <Icon name="alert" size={16} />
          <div>
            {statusError ? (
              <>
                <b>The API server isn’t running.</b> Open a second terminal in the FrameCut folder and run <code>npm run api</code>, then reload this page.
              </>
            ) : (
              <>
                <b>Set your NVIDIA API key.</b> Add <code>NVIDIA_API_KEY</code> to <code>.env</code> and restart <code>npm run api</code>.
              </>
            )}
          </div>
        </div>
      )}

      <div className="ae-grid">
        {/* ------------------------------------------------ left: footage + brief */}
        <aside className="ae-left">
          <section className="ae-card">
            <div className="ae-card-head">
              <h2>
                <Icon name="film" size={16} /> Footage
              </h2>
              <span>{totalItems ? `${totalItems} file${totalItems > 1 ? 's' : ''}` : 'Videos, photos & music'}</span>
            </div>
            <div
              className={`ae-drop${dragging ? ' dragging' : ''}${totalItems ? ' compact' : ''}`}
              onDragOver={(event) => {
                event.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              onClick={() => input.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && input.current?.click()}
            >
              <Icon name="cloudUpload" size={totalItems ? 18 : 30} />
              <div>
                <b>{totalItems ? 'Add more clips' : 'Drop your clips here'}</b>
                {!totalItems && <small>Upload one long video or many clips — plus photos and a music track. The AI arranges everything.</small>}
              </div>
            </div>

            <ul className="ae-files">
              {clips.map((clip, index) => {
                const thumb = clip.thumbnail ? fileUrl(project!.id, clip.thumbnail) : null
                const local = localPreview[clip.id]
                return (
                  <li key={clip.id}>
                    <div className="ae-thumb" style={{ borderColor: CLIP_COLORS[index % CLIP_COLORS.length] }}>
                      {thumb ? <img src={thumb} alt="" /> : local && clip.kind !== 'audio' && !/\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(clip.name) ? /\.(jpe?g|png|webp|bmp)$/i.test(clip.name) ? <img src={local} alt="" /> : <video src={`${local}#t=0.5`} muted preload="metadata" /> : <Icon name={kindIcon(clip.kind, clip.name)} size={18} />}
                      <em>{clip.id}</em>
                    </div>
                    <div className="ae-file-meta">
                      <b title={clip.name}>{clip.name}</b>
                      <small>
                        {clip.kind ? (
                          <>
                            {clip.kind === 'audio' ? (clip.audioType === 'music' ? `Music${clip.bpm ? ` · ${clip.bpm} BPM` : ''}` : 'Voice audio') : clip.kind === 'image' ? 'Photo' : 'Video'}
                            {clip.duration ? ` · ${formatTime(clip.duration)}` : ''}
                            {clip.width ? ` · ${clip.width}×${clip.height}` : ''}
                            {clip.hasSpeech ? ' · speech' : ''}
                          </>
                        ) : (
                          `${formatSize(clip.size)} · uploaded`
                        )}
                      </small>
                      {clip.source === 'Pexels' && clip.sourceUrl && (
                        <a className="ae-credit" href={clip.sourceUrl} target="_blank" rel="noreferrer">
                          Pexels · {clip.creator || 'Creator'}
                        </a>
                      )}
                      {clip.summary && <p>{clip.summary}</p>}
                    </div>
                    <button className="ae-icon-btn" onClick={() => removeClip(clip)} disabled={running || busy} aria-label={`Remove ${clip.name}`}>
                      <Icon name="trash" size={14} />
                    </button>
                  </li>
                )
              })}
              {pending.map((item) => (
                <li key={item.key} className={item.error ? 'error' : ''}>
                  <div className="ae-thumb">
                    {item.file.type.startsWith('image/') ? <img src={item.url} alt="" /> : item.file.type.startsWith('video/') ? <video src={`${item.url}#t=0.5`} muted preload="metadata" /> : <Icon name="audioLines" size={18} />}
                  </div>
                  <div className="ae-file-meta">
                    <b title={item.file.name}>{item.file.name}</b>
                    <small>{item.error ? item.error : item.progress > 0 ? `Uploading ${Math.round(item.progress * 100)}%` : `${formatSize(item.file.size)} · ready`}</small>
                    {item.progress > 0 && !item.error && (
                      <div className="ae-bar">
                        <i style={{ width: `${item.progress * 100}%` }} />
                      </div>
                    )}
                  </div>
                  <button
                    className="ae-icon-btn"
                    disabled={busy}
                    onClick={() => {
                      URL.revokeObjectURL(item.url)
                      setPending((list) => list.filter((p) => p.key !== item.key))
                    }}
                    aria-label={`Remove ${item.file.name}`}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="ae-card">
            <div className="ae-card-head">
              <h2>
                <Icon name="image" size={16} /> Pexels stock library
              </h2>
              <a href="https://www.pexels.com/license/" target="_blank" rel="noreferrer">
                License
              </a>
            </div>
            <p className="ae-stock-description">Search licensed stock photos and videos, then choose which assets to add to your footage. Music can still be uploaded from your device.</p>
            {status?.stockConfigured === false && (
              <p className="ae-stock-setup">Set <code>PEXELS_API_KEY</code> in the API server’s <code>.env</code> file and restart <code>npm run api</code>.</p>
            )}
            <div className="ae-stock-search">
              <input
                value={stockQuery}
                onChange={(event) => setStockQuery(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && !stockBusy && void searchStockAssets()}
                placeholder="Describe a shot or search phrase"
                aria-label="Stock media search query"
              />
              <button type="button" className="ae-stock-prompt" onClick={() => setStockQuery(prompt)} disabled={!prompt.trim()}>
                Use prompt
              </button>
            </div>
            <div className="ae-stock-controls">
              <div className="ae-seg" aria-label="Stock media type">
                <button className={stockKind === 'video' ? 'active' : ''} onClick={() => setStockKind('video')}>Videos</button>
                <button className={stockKind === 'photo' ? 'active' : ''} onClick={() => setStockKind('photo')}>Photos</button>
              </div>
              <button className="ae-primary" onClick={() => void searchStockAssets()} disabled={stockBusy || !status?.stockConfigured || !stockQuery.trim()}>
                {stockBusy ? <Icon name="loader" size={14} spin /> : <Icon name="zoomIn" size={14} />}
                Search
              </button>
            </div>
            {stockError && (
              <p className="ae-error" role="alert">
                <Icon name="alert" size={14} /> {stockError}
              </p>
            )}
            {stockSearched && stockResults.length > 0 && (
              <ul className="ae-stock-results">
                {stockResults.map((asset) => (
                  <li key={`${asset.kind}-${asset.id}`}>
                    <a className="ae-stock-preview" href={asset.sourceUrl} target="_blank" rel="noreferrer" aria-label={`View ${asset.title} on Pexels`}>
                      <img src={asset.previewUrl} alt="" loading="lazy" />
                      <span>{asset.kind === 'video' ? 'VIDEO' : 'PHOTO'}</span>
                    </a>
                    <div className="ae-stock-meta">
                      <b title={asset.title}>{asset.creator}</b>
                      <small>{asset.width && asset.height ? `${asset.width}×${asset.height}` : 'Pexels'}{asset.duration ? ` · ${formatTime(asset.duration)}` : ''}</small>
                      <a href={asset.sourceUrl} target="_blank" rel="noreferrer">View on Pexels</a>
                    </div>
                    <button className="ae-stock-add" onClick={() => void addStockAsset(asset)} disabled={Boolean(stockImporting) || busy || running} aria-label={`Import ${asset.title}`}>
                      {stockImporting === asset.id ? <Icon name="loader" size={14} spin /> : <Icon name="plus" size={14} />}
                      {stockImporting === asset.id ? 'Adding' : 'Add'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="ae-card">
            <div className="ae-card-head">
              <h2>
                <Icon name="sparkles" size={16} /> Creative brief
              </h2>
              <span>one prompt</span>
            </div>
            <textarea className="ae-prompt" rows={4} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe the video you want: platform, length, mood, story, music, text… e.g. “A 45s cinematic recap of our Bali trip for Reels, start with the drone shot, warm look, captions on the talking parts”" />
            <div className="ae-presets">
              {PRESETS.map((preset) => (
                <button key={preset.label} onClick={() => setPrompt(preset.prompt)} className={prompt === preset.prompt ? 'active' : ''} title={preset.prompt}>
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="ae-options">
              <label>Format</label>
              <div className="ae-seg">
                {ASPECTS.map((option) => (
                  <button key={option.value} className={aspect === option.value ? 'active' : ''} onClick={() => setAspect(option.value)}>
                    {option.label}
                  </button>
                ))}
              </div>
              <label>Length</label>
              <div className="ae-seg">
                {LENGTHS.map((option) => (
                  <button key={option.label} className={length === option.value ? 'active' : ''} onClick={() => setLength(option.value)}>
                    {option.label}
                  </button>
                ))}
              </div>
              <label>Captions</label>
              <div className="ae-seg">
                {CAPTIONS.map((option) => (
                  <button key={option.value} className={captions === option.value ? 'active' : ''} onClick={() => setCaptions(option.value)}>
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            {error && (
              <p className="ae-error" role="alert">
                <Icon name="alert" size={14} /> {error}
              </p>
            )}
            <button className="ae-generate" disabled={!canGenerate} onClick={() => start('new')}>
              {busy || running ? <Icon name="loader" size={16} spin /> : <Icon name="wand" size={16} />}
              {busy ? 'Uploading…' : running ? 'Editing…' : result ? 'Generate a new edit' : 'Generate edit'}
            </button>
          </section>
        </aside>

        {/* ------------------------------------------------ right: progress + result */}
        <main className="ae-right">
          {job && (running || job.status === 'failed' || job.status === 'cancelled') && <Progress project={project!} />}

          {result ? (
            <ResultView project={project!} history={shownHistory} onSelectRun={setViewRun} refine={refine} setRefine={setRefine} onRefine={() => start('revise')} disabled={busy || running} />
          ) : (
            !job &&
            (resuming ? (
              <div className="ae-loading">
                <Icon name="loader" size={18} spin /> Loading your project…
              </div>
            ) : (
              <EmptyState status={status} />
            ))
          )}
        </main>
      </div>

      <input
        ref={input}
        type="file"
        multiple
        className="hidden"
        accept={ACCEPT}
        onChange={(event) => {
          if (event.target.files) addFiles(event.target.files)
          event.target.value = ''
        }}
      />
    </div>
  )
}

function EmptyState({ status }: { status: PipelineStatus | null }) {
  const steps: { icon: IconName; title: string; body: string; model?: string }[] = [
    { icon: 'eye', title: 'Watch', body: 'Detects every shot and logs what’s in it — subjects, shot type, quality, energy.', model: status?.models.vision },
    { icon: 'mic', title: 'Listen', body: 'Transcribes speech with timings, finds pauses, detects the music tempo.', model: status?.models.audio },
    { icon: 'sparkles', title: 'Direct', body: 'Arranges the story, picks the best takes, pacing, transitions, text, captions and grade.', model: status?.models.director },
    { icon: 'film', title: 'Render', body: 'Frames for the platform, cuts on the beat, mixes and ducks music, normalises loudness.', model: 'FFmpeg' },
  ]
  return (
    <div className="ae-empty">
      <div className="ae-empty-hero">
        <Icon name="wand" size={28} />
        <h1>Raw clips in. Finished edit out.</h1>
        <p>Upload your footage, describe the result in one prompt, and a team of NVIDIA NIM models edits it like a professional editor.</p>
      </div>
      <div className="ae-pipeline">
        {steps.map((step, index) => (
          <article key={step.title}>
            <span>{String(index + 1).padStart(2, '0')}</span>
            <Icon name={step.icon} size={20} />
            <h3>{step.title}</h3>
            <p>{step.body}</p>
            {step.model && <code>{shortModel(step.model)}</code>}
          </article>
        ))}
      </div>
    </div>
  )
}

function Progress({ project }: { project: Project }) {
  const job = project.job!
  const logRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [job.log.length])
  const [cancelling, setCancelling] = useState(false)
  return (
    <section className={`ae-card ae-progress ${job.status}`}>
      <div className="ae-card-head">
        <h2>
          {job.status === 'running' ? <Icon name="loader" size={16} spin /> : <Icon name="alert" size={16} />}
          {job.status === 'running' ? (job.revise ? 'Revising your edit' : 'Editing your video') : job.status === 'cancelled' ? 'Cancelled' : 'Edit failed'}
        </h2>
        {job.status === 'running' && (
          <button
            className="ae-ghost"
            disabled={cancelling}
            onClick={() => {
              setCancelling(true)
              cancelJob(project.id).finally(() => setCancelling(false))
            }}
          >
            <Icon name="x" size={14} /> Cancel
          </button>
        )}
      </div>
      <p className="ae-progress-prompt">“{job.prompt}”</p>
      <div className="ae-bar big">
        <i style={{ width: `${Math.round(job.progress * 100)}%` }} />
      </div>
      <ol className="ae-steps">
        {job.steps.map((step) => (
          <li key={step.id} className={step.status}>
            <span className="ae-step-dot">{step.status === 'done' ? <Icon name="check" size={12} /> : step.status === 'running' ? <Icon name="loader" size={12} spin /> : step.status === 'failed' ? <Icon name="x" size={12} /> : null}</span>
            <div>
              <b>{step.label}</b>
              <small>
                <code>{step.model}</code> {step.detail && `· ${step.detail}`}
                {step.status === 'running' && step.startedAt && <Elapsed since={step.startedAt} />}
              </small>
            </div>
          </li>
        ))}
      </ol>
      {job.error && <p className="ae-error">{job.error.split('\n')[0]}</p>}
      <div className="ae-log" ref={logRef}>
        {job.log.map((line, index) => (
          <div key={index}>
            <time>{new Date(line.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
            {line.message}
          </div>
        ))}
      </div>
    </section>
  )
}

function ResultView({
  project,
  history,
  onSelectRun,
  refine,
  setRefine,
  onRefine,
  disabled,
}: {
  project: Project
  history?: Project['history'][number] | null
  onSelectRun: (runId: string | null) => void
  refine: string
  setRefine: (value: string) => void
  onRefine: () => void
  disabled: boolean
}) {
  const result = project.result!
  const edl = result.edl
  const video = history?.video ?? result.video
  const poster = history?.poster ?? result.poster
  const portrait = result.height > result.width
  const clipIndex = useMemo(() => new Map(project.clips.map((clip, index) => [clip.id, index])), [project.clips])
  const clipById = useMemo(() => new Map(project.clips.map((clip) => [clip.id, clip])), [project.clips])
  const [open, setOpen] = useState(false)

  return (
    <div className="ae-result">
      <section className="ae-card ae-player-card">
        <div className={`ae-player${portrait ? ' portrait' : ''}`}>
          <video key={video} src={video} poster={poster} controls playsInline />
        </div>
        <div className="ae-result-info">
          <span className="ae-eyebrow">{history ? 'Earlier version' : 'Latest edit'}</span>
          <h1>{history?.title ?? edl.title}</h1>
          {!history && <p>{edl.summary}</p>}
          {history && (
            <button className="ae-ghost" onClick={() => onSelectRun(null)}>
              Back to latest
            </button>
          )}
          {!history && (
            <>
              <div className="ae-stats">
                <Stat icon="gauge" label="Length" value={formatTime(result.duration)} />
                <Stat icon="scissors" label="Shots" value={String(edl.segments.length)} />
                <Stat icon="crop" label="Format" value={`${edl.format.aspect} · ${edl.format.fit}`} />
                <Stat icon="palette" label="Look" value={edl.look} />
                <Stat icon="captions" label="Captions" value={edl.captions.enabled ? edl.captions.style : 'off'} />
                <Stat icon="audioLines" label="Music" value={edl.music ? `${Math.round(edl.music.volume * 100)}%${edl.music.syncCuts ? ' · beat-synced' : ''}` : 'none'} />
              </div>
              <div className="ae-downloads">
                <a className="ae-primary" href={`${result.video}?download`} download>
                  <Icon name="download" size={15} /> Download MP4
                </a>
                {result.srt && (
                  <a className="ae-ghost" href={`${result.srt}?download`} download>
                    <Icon name="captions" size={14} /> Captions .srt
                  </a>
                )}
                <a className="ae-ghost" href={`${result.edlUrl}?download`} download>
                  <Icon name="rows" size={14} /> Edit plan .json
                </a>
              </div>
              <small className="ae-model">
                Directed by <code>{shortModel(result.model)}</code> · {result.width}×{result.height}
              </small>
              {[...(result.warnings ?? []), ...edl.unsupported.map((item) => `Not supported: ${item}`)].map((warning) => (
                <p key={warning} className="ae-warning">
                  <Icon name="alert" size={13} /> {warning}
                </p>
              ))}
            </>
          )}
        </div>
      </section>

      {!history && (
        <section className="ae-card">
          <div className="ae-card-head">
            <h2>
              <Icon name="sparkles" size={16} /> Refine with a follow-up
            </h2>
            <span>keeps everything else</span>
          </div>
          <div className="ae-refine">
            <input value={refine} onChange={(event) => setRefine(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && !disabled && onRefine()} placeholder="e.g. Make it faster, swap the opening shot, remove the captions, use a moodier grade…" />
            <button className="ae-primary" disabled={disabled || !refine.trim()} onClick={onRefine}>
              <Icon name="arrowUp" size={15} /> Apply
            </button>
          </div>
          <div className="ae-presets small">
            {['Make it 15 seconds shorter', 'Faster cuts and more energy', 'Start with a stronger hook', 'Turn off captions', 'Warmer, cinematic grade', 'Make it 9:16 vertical'].map((idea) => (
              <button key={idea} onClick={() => setRefine(idea)}>
                {idea}
              </button>
            ))}
          </div>
        </section>
      )}

      {!history && (
        <section className="ae-card">
          <div className="ae-card-head">
            <h2>
              <Icon name="layers" size={16} /> Edit decision list
            </h2>
            <button className="ae-ghost" onClick={() => setOpen(!open)}>
              {open ? 'Hide shots' : `Show ${edl.segments.length} shots`}
            </button>
          </div>
          <div className="ae-timeline" aria-label="Timeline">
            {edl.segments.map((segment, index) => {
              const duration = (segment.end - segment.start) / segment.speed
              return (
                <div key={index} className="ae-tl-seg" style={{ flexGrow: duration, background: CLIP_COLORS[(clipIndex.get(segment.clip) ?? 0) % CLIP_COLORS.length] }} title={`${segment.clip} ${segment.start.toFixed(1)}–${segment.end.toFixed(1)}s · ${segment.note}`}>
                  {segment.transition !== 'cut' && index > 0 && <i className="ae-tl-trans" title={segment.transition} />}
                </div>
              )
            })}
          </div>
          <div className="ae-tl-legend">
            {edl.texts.length > 0 && <span>{edl.texts.length} text overlay{edl.texts.length > 1 ? 's' : ''}</span>}
            {edl.music && <span>♪ {clipById.get(edl.music.clip)?.name ?? edl.music.clip}</span>}
            <span>{formatTime(edl.duration)}</span>
          </div>
          {open && <ShotList edl={edl} project={project} clipIndex={clipIndex} />}
        </section>
      )}

      {project.history.length > 1 && (
        <section className="ae-card">
          <div className="ae-card-head">
            <h2>
              <Icon name="repeat" size={16} /> Versions
            </h2>
            <span>{project.history.length}</span>
          </div>
          <div className="ae-versions">
            {[...project.history].reverse().map((item, index) => (
              <button key={item.runId} className={(history?.runId ?? result.runId) === item.runId ? 'active' : ''} onClick={() => onSelectRun(index === 0 ? null : item.runId)}>
                <img src={item.poster} alt="" />
                <span>
                  <b>{item.title}</b>
                  <small>{item.prompt}</small>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

function ShotList({ edl, project, clipIndex }: { edl: Edl; project: Project; clipIndex: Map<string, number> }) {
  const clipById = new Map(project.clips.map((clip) => [clip.id, clip]))
  let cursor = 0
  return (
    <ol className="ae-shots">
      {edl.segments.map((segment, index) => {
        const clip = clipById.get(segment.clip)
        const mid = (segment.start + segment.end) / 2
        const frame = clip?.frames?.length ? clip.frames.reduce((best, f) => (Math.abs(f.t - mid) < Math.abs(best.t - mid) ? f : best)) : null
        if (index > 0 && segment.transition !== 'cut') cursor -= segment.transitionDuration
        const at = cursor
        cursor += (segment.end - segment.start) / segment.speed
        return (
          <li key={index}>
            <div className="ae-shot-thumb" style={{ borderColor: CLIP_COLORS[(clipIndex.get(segment.clip) ?? 0) % CLIP_COLORS.length] }}>
              {frame ? <img src={fileUrl(project.id, frame.frame)} alt="" /> : <Icon name="film" size={16} />}
            </div>
            <div>
              <b>
                {formatTime(at)} · {clip?.name ?? segment.clip}
              </b>
              <small>
                source {segment.start.toFixed(1)}–{segment.end.toFixed(1)}s{segment.speed !== 1 ? ` · ${segment.speed}×` : ''}
                {segment.motion !== 'none' ? ` · ${segment.motion}` : ''}
                {index > 0 && segment.transition !== 'cut' ? ` · ${segment.transition}` : ''}
                {segment.audio === 'mute' ? ' · muted' : ''}
              </small>
              {segment.note && <p>{segment.note}</p>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function Elapsed({ since }: { since: string }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.round((Date.now() - new Date(since).getTime()) / 1000))
  return <> · {seconds >= 60 ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`}</>
}

function Stat({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  return (
    <div>
      <Icon name={icon} size={14} />
      <span>{label}</span>
      <b>{value}</b>
    </div>
  )
}
