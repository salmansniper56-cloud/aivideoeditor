import { useCallback, useState } from 'react'
import { Icon } from '../components/Icon'
import { useIntroAgent } from './IntroAgent'
import { IntroPanel, IntroTemplate, IntroScript } from './types'
import './intro.css'

function WelcomePanel({ onStart }: { onStart: (prompt: string) => void }) {
  const [prompt, setPrompt] = useState('')
  return (
    <div className="intro-panel intro-welcome">
      <div className="intro-card">
        <Icon name="sparkles" size={36} />
        <h2>Company Intro Agent</h2>
        <p>Tell me what kind of intro video you need. I'll write the script, pick a template, and build the interface for it.</p>
        <textarea
          className="intro-textarea"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="e.g. Make a 30-second tech company intro for 'Neon Labs' with a dark cyan theme, fast cuts, and glitch text"
          rows={4}
        />
        <div className="intro-row">
          <button className="intro-btn primary" disabled={!prompt.trim()} onClick={() => onStart(prompt.trim())}>
            <Icon name="arrowRight" size={14} /> Build it
          </button>
        </div>
      </div>
    </div>
  )
}

function ScriptPanel({ script, onNext, onRegenerate }: { script: IntroScript | null; onNext: () => void; onRegenerate: () => void }) {
  if (!script) return null
  return (
    <div className="intro-panel intro-script">
      <div className="intro-card">
        <h3>Script</h3>
        <div className="intro-script-grid">
          <div>
            <label>Company</label>
            <input className="intro-input" defaultValue={script.company} readOnly />
          </div>
          <div>
            <label>Tagline</label>
            <input className="intro-input" defaultValue={script.tagline} readOnly />
          </div>
          <div>
            <label>Duration</label>
            <input className="intro-input" type="number" defaultValue={script.duration} readOnly />
          </div>
          <div>
            <label>Look</label>
            <input className="intro-input" defaultValue={script.look} readOnly />
          </div>
        </div>
        <div className="intro-scenes">
          {script.scenes.map((s) => (
            <div key={s.id} className="intro-scene">
              <div className="intro-scene-head">
                <span className="intro-scene-num">{s.id}</span>
                <span className="intro-scene-title">{s.title}</span>
                <span className="intro-scene-dur">{s.duration}s</span>
              </div>
              <div className="intro-scene-body">
                <p><strong>Voiceover:</strong> {s.voiceover}</p>
                <p><strong>Text:</strong> {s.text}</p>
                <p><strong>Visual:</strong> {s.visual}</p>
                <p><strong>Motion:</strong> {s.motion}</p>
              </div>
            </div>
          ))}
        </div>
        <div className="intro-row">
          <button className="intro-btn" onClick={onRegenerate}>Regenerate script</button>
          <button className="intro-btn primary" onClick={onNext}>Use this script</button>
        </div>
      </div>
    </div>
  )
}

function TemplatePanel({ template, onSelect }: { template: IntroTemplate | null; onSelect: (t: IntroTemplate) => void }) {
  const templates: { id: IntroTemplate; name: string; desc: string; color: string }[] = [
    { id: 'tech', name: 'Tech', desc: 'Dark, neon accents, fast cuts, glitch text', color: '#22d3ee' },
    { id: 'corporate', name: 'Corporate', desc: 'Clean, blue/gray, smooth transitions, professional', color: '#3b82f6' },
    { id: 'creative', name: 'Creative', desc: 'Vibrant, playful, bold typography, energetic', color: '#a855f7' },
    { id: 'minimal', name: 'Minimal', desc: 'White space, thin lines, elegant, calm', color: '#64748b' },
  ]
  return (
    <div className="intro-panel intro-template">
      <div className="intro-card">
        <h3>Choose a style</h3>
        <div className="intro-template-grid">
          {templates.map((t) => (
            <button
              key={t.id}
              className={`intro-template-btn ${template === t.id ? 'intro-template-active' : ''}`}
              onClick={() => onSelect(t.id)}
            >
              <div className="intro-template-dot" style={{ backgroundColor: t.color }} />
              <div>
                <div className="intro-template-name">{t.name}</div>
                <div className="intro-template-desc">{t.desc}</div>
              </div>
            </button>
          ))}
        </div>
        {template && (
          <div className="intro-row">
            <button className="intro-btn primary" onClick={() => onSelect(template)}>Continue with {template}</button>
          </div>
        )}
      </div>
    </div>
  )
}

function AssetsPanel({ onNext }: { onNext: () => void }) {
  const [logo, setLogo] = useState<File | null>(null)
  const [brandColor, setBrandColor] = useState('#22d3ee')
  const [clips, setClips] = useState<File[]>([])

  return (
    <div className="intro-panel intro-assets">
      <div className="intro-card">
        <h3>Add your assets</h3>
        <div className="intro-asset-row">
          <label>Logo</label>
          <input type="file" accept="image/*" onChange={(e) => setLogo(e.target.files?.[0] ?? null)} />
          {logo && <span className="intro-asset-ok">{logo.name}</span>}
        </div>
        <div className="intro-asset-row">
          <label>Brand color</label>
          <input type="color" value={brandColor} onChange={(e) => setBrandColor(e.target.value)} />
        </div>
        <div className="intro-asset-row">
          <label>Extra clips / photos</label>
          <input type="file" accept="video/*,image/*" multiple onChange={(e) => setClips(Array.from(e.target.files ?? []))} />
          {clips.length > 0 && <span className="intro-asset-ok">{clips.length} file(s)</span>}
        </div>
        <div className="intro-row">
          <button className="intro-btn primary" onClick={onNext}>Continue to preview</button>
        </div>
      </div>
    </div>
  )
}

function PreviewPanel({ script, onRender }: { script: IntroScript | null; onRender: () => void }) {
  if (!script) return null
  return (
    <div className="intro-panel intro-preview">
      <div className="intro-card">
        <h3>Preview</h3>
        <div className="intro-preview-grid">
          <div className="intro-preview-scene">
            <div className="intro-preview-frame">Scene 1: {script.scenes[0]?.title}</div>
          </div>
          <div className="intro-preview-scene">
            <div className="intro-preview-frame">Scene 2: {script.scenes[1]?.title}</div>
          </div>
          <div className="intro-preview-scene">
            <div className="intro-preview-frame">Scene 3: {script.scenes[2]?.title}</div>
          </div>
        </div>
        <p className="intro-preview-note">This is a visual outline. The agent will render the actual video next.</p>
        <div className="intro-row">
          <button className="intro-btn primary" onClick={onRender}>
            <Icon name="play" size={14} /> Render intro video
          </button>
        </div>
      </div>
    </div>
  )
}

export default function IntroStudio({ onExit }: { onExit: () => void }) {
  const { busy, error, analyze } = useIntroAgent()
  const [step, setStep] = useState<IntroPanel>('welcome')
  const [template, setTemplate] = useState<IntroTemplate | null>(null)
  const [agentMessage, setAgentMessage] = useState('')

  const handleStart = useCallback(async (prompt: string) => {
    setAgentMessage('Analyzing your request…')
    const p = await analyze(prompt, {})
    if (p) {
      setAgentMessage(p.reason)
      setTemplate(p.template)
      setStep('script')
    }
  }, [analyze])

  return (
    <div className="intro">
      <div className="intro-header">
        <button className="intro-back" onClick={onExit}>
          <Icon name="arrowLeft" size={15} /> FrameCut
        </button>
        <span className="intro-title">Company Intro Agent</span>
        {busy && <span className="intro-busy"><Icon name="loader" size={13} spin /> Working</span>}
      </div>

      <div className="intro-body">
        <aside className="intro-side">
          <div className="intro-step-indicator">
            {['welcome', 'script', 'template', 'assets', 'preview'].map((s) => (
              <div
                key={s}
                className={`intro-step ${step === s ? 'intro-step-active' : ''}`}
              >
                <Icon name={s === 'welcome' ? 'sparkles' : s === 'script' ? 'messageSquare' : s === 'template' ? 'palette' : s === 'assets' ? 'image' : 'play'} size={13} />
                <span className="intro-step-label">{s.charAt(0).toUpperCase() + s.slice(1)}</span>
              </div>
            ))}
          </div>
          {error && <div className="intro-error">{error}</div>}
          {agentMessage && <div className="intro-agent-msg">{agentMessage}</div>}
        </aside>

        <main className="intro-main">
          {step === 'welcome' && <WelcomePanel onStart={handleStart} />}
          {step === 'script' && <ScriptPanel script={null} onNext={() => setStep('template')} onRegenerate={() => {}} />}
          {step === 'template' && <TemplatePanel template={template} onSelect={(t) => { setTemplate(t); setStep('assets') }} />}
          {step === 'assets' && <AssetsPanel onNext={() => setStep('preview')} />}
          {step === 'preview' && <PreviewPanel script={null} onRender={() => {}} />}
        </main>
      </div>
    </div>
  )
}
