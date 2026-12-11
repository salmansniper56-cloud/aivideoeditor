import { useRef, useState, type DragEvent } from 'react'
import { Icon, type IconName } from '../components/Icon'

const EXAMPLES = ['Remove the pauses and add bold captions', 'Make it viral for TikTok', 'Cut it to the best 30 seconds', 'Give it a cinematic look']

const STEPS: { n: string; icon: IconName; title: string; body: string }[] = [
  { n: '01', icon: 'cloudUpload', title: 'Upload', body: 'Drop in a video or photo. FrameCut scans scenes, waveform and pauses instantly.' },
  { n: '02', icon: 'wand', title: 'Describe', body: 'Ask in plain English. The agent plans the edit and works through it step by step.' },
  { n: '03', icon: 'download', title: 'Export', body: 'Review on the semantic timeline, refine with follow-ups, and export the finished file.' },
]

export default function Landing({ onStart, onAutoEdit }: { onStart: (file: File, prompt: string) => void; onAutoEdit: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [prompt, setPrompt] = useState('')
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')

  const accept = (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('video/') && !file.type.startsWith('image/')) {
      setError('Choose a video or photo — MP4, MOV, WebM, JPG, PNG or WebP.')
      return
    }
    setError('')
    onStart(file, prompt.trim())
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    accept(event.dataTransfer.files[0])
  }

  return (
    <div className="landing" id="top">
      <nav className="landing-nav">
        <a className="landing-logo" href="#top">
          <span>
            <Icon name="scissors" size={18} />
          </span>
          FrameCut<b>AI</b>
        </a>
        <div className="nav-center">
          <a className="active" href="#top">
            <Icon name="sparkles" size={14} />
            Home
          </a>
          <a href="#showcase">Showcase</a>
          <a href="#how-it-works">How it works</a>
          <button className="nav-auto-edit" onClick={onAutoEdit}>
            <Icon name="wand" size={14} />
            AI Auto Edit
          </button>
          <a href="#/learning">
            <Icon name="zap" size={14} />
            AI Learning
          </a>
          <a href="#/admin">
            <Icon name="shield" size={14} />
            Admin
          </a>
        </div>
        <button className="launch-button" onClick={() => input.current?.click()}>
          Start creating <Icon name="arrowRight" size={14} />
        </button>
      </nav>

      <main className="landing-main">
        <div className="ambient ambient-one" />
        <div className="ambient ambient-two" />
        <section className="hero-section">
          <div className="hero-content">
            <div className="hero-pill">
              <Icon name="sparkles" size={14} /> Prompt-driven editing
            </div>
            <h1>
              Upload. Describe.
              <br />
              <span>Get stunning results.</span>
            </h1>
            <p>Turn raw footage and photos into polished content. Tell FrameCut what you want — it cuts the pauses, writes word-timed captions, reframes for every platform and grades the color.</p>
            <div className="benefits">
              <div>
                <span>
                  <Icon name="wand" />
                </span>
                <p>
                  <b>Prompt-first</b>
                  <small>Edit in plain English</small>
                </p>
              </div>
              <div>
                <span>
                  <Icon name="captions" />
                </span>
                <p>
                  <b>Auto captions</b>
                  <small>Word-timed, 20 languages</small>
                </p>
              </div>
              <div>
                <span>
                  <Icon name="shield" />
                </span>
                <p>
                  <b>Private</b>
                  <small>Processed on your device</small>
                </p>
              </div>
            </div>
          </div>

          <div
            className={`upload-shell${dragging ? ' dragging' : ''}`}
            onDragOver={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <div className="upload-glow" />
            <button className="hero-upload" onClick={() => input.current?.click()}>
              <span className="cloud-mark">
                <Icon name="cloudUpload" size={30} />
              </span>
              <b>Drop your video or photo here</b>
              <small>or choose a file from your device</small>
              <span className="choose-button">
                <Icon name="folder" /> Choose file
              </span>
              <em>MP4 · MOV · WEBM · JPG · PNG · WEBP</em>
            </button>
            <div className="hero-prompt">
              <label htmlFor="hero-prompt">
                <Icon name="sparkles" size={14} /> What should FrameCut do? <span>Optional</span>
              </label>
              <textarea id="hero-prompt" rows={2} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="e.g. Remove the pauses, add bold captions and make it vertical for Reels" />
              <div className="hero-chips">
                {EXAMPLES.map((example) => (
                  <button key={example} className={prompt === example ? 'active' : ''} onClick={() => setPrompt(example)}>
                    {example}
                  </button>
                ))}
              </div>
            </div>
            <button className="auto-edit-cta" onClick={onAutoEdit}>
              <span>
                <Icon name="layers" size={18} />
              </span>
              <span>
                <b>Have several clips? Try AI Auto Edit</b>
                <small>Upload many clips, photos and music — NVIDIA NIM models arrange and edit the whole video from one prompt.</small>
              </span>
              <Icon name="arrowRight" size={16} />
            </button>
            {error && (
              <p className="upload-error" role="alert">
                <Icon name="alert" size={14} />
                {error}
              </p>
            )}
          </div>
        </section>

        <section className="showcase" id="showcase">
          <div className="showcase-heading">
            <div>
              <span>SEE WHAT’S POSSIBLE</span>
              <h2>From raw to remarkable.</h2>
            </div>
            <p>One upload. One prompt. A completely new result.</p>
          </div>
          <div className="showcase-grid">
            <article className="result-card">
              <div className="split-before" />
              <div className="split-after" />
              <span className="before-label">Before</span>
              <span className="after-label">After</span>
              <i className="split-line">
                <b>
                  <Icon name="chevronLeft" size={12} />
                  <Icon name="chevronRight" size={12} />
                </b>
              </i>
              <footer>
                <Icon name="palette" />
                <b>Cinematic color grade</b>
              </footer>
            </article>
            <article className="result-card">
              <img src="/framecut-skater.jpg" alt="Skateboarder clip tightened with FrameCut" />
              <div className="mini-timeline" aria-hidden="true">
                <i />
                <b />
                <i />
                <b />
                <i />
              </div>
              <footer>
                <Icon name="scissors" />
                <b>Pauses removed automatically</b>
              </footer>
            </article>
            <article className="result-card social-card">
              <img src="/framecut-skater.jpg" alt="Vertical social video with captions" />
              <div className="caption-demo">
                MAKE EVERY
                <br />
                <strong>SECOND</strong> COUNT
              </div>
              <footer>
                <Icon name="captions" />
                <b>Word-timed captions</b>
              </footer>
            </article>
          </div>
        </section>

        <section className="steps" id="how-it-works">
          <span>THREE SIMPLE STEPS</span>
          <h2>
            From idea to export
            <br />
            without the learning curve.
          </h2>
          <div>
            {STEPS.map((step) => (
              <article key={step.n}>
                <b>{step.n}</b>
                <Icon name={step.icon} size={24} />
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </article>
            ))}
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <span>
          <Icon name="scissors" size={14} /> FrameCut
        </span>
        <p>Edits run in your browser — your media is never uploaded.</p>
      </footer>

      <input
        ref={input}
        type="file"
        className="hidden"
        accept="video/*,image/*"
        onChange={(event) => {
          accept(event.target.files?.[0])
          event.target.value = ''
        }}
      />
    </div>
  )
}
