import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'

export type IntroScreenResult = {
  projectName: string
  prompt: string
}

export default function IntroScreen({ onComplete }: { onComplete: (result: IntroScreenResult) => void }) {
  const [step, setStep] = useState<'welcome' | 'project' | 'prompt'>('welcome')
  const [projectName, setProjectName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [loading, setLoading] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let count = 0
    const createParticle = () => {
      const p = document.createElement('div')
      p.className = 'antigrav-particle'
      const x = Math.random() * 100
      const y = Math.random() * 100
      const size = 4 + Math.random() * 12
      const delay = Math.random() * 8
      const duration = 15 + Math.random() * 25
      p.style.left = `${x}%`
      p.style.top = `${y}%`
      p.style.width = `${size}px`
      p.style.height = `${size}px`
      p.style.animationDelay = `${delay}s`
      p.style.animationDuration = `${duration}s`
      p.style.opacity = String(0.3 + Math.random() * 0.5)
      container.appendChild(p)
      count++
      if (count < 40) requestAnimationFrame(createParticle)
    }
    createParticle()
    return () => {
      container.querySelectorAll('.antigrav-particle').forEach((p) => p.remove())
    }
  }, [])

  const handleNext = useCallback(() => {
    if (step === 'welcome') {
      setStep('project')
    } else if (step === 'project') {
      if (!projectName.trim()) return
      setStep('prompt')
    } else if (step === 'prompt') {
      setLoading(true)
      setTimeout(() => {
        setLoading(false)
        onComplete({ projectName: projectName.trim(), prompt: prompt.trim() })
      }, 800)
    }
  }, [step, projectName, prompt, onComplete])

  return (
    <div className="antigrav-intro" ref={containerRef}>
      <div className="antigrav-bg">
        <div className="antigrav-orb orb-1" />
        <div className="antigrav-orb orb-2" />
        <div className="antigrav-orb orb-3" />
      </div>

      <div className="antigrav-content">
        {step === 'welcome' && (
          <div className="antigrav-card antigrav-welcome">
            <div className="antigrav-badge">
              <Icon name="sparkles" size={20} />
              <span>FrameCut AI</span>
            </div>
            <h1>Create something<br /><span className="antigrav-gradient">impossible</span></h1>
            <p className="antigrav-lead">
              The antigravity video editor. Float your ideas into reality with AI-powered editing.
            </p>
            <div className="antigrav-features">
              <div className="antigrav-feature">
                <Icon name="wand" size={16} />
                <span>Prompt-first editing</span>
              </div>
              <div className="antigrav-feature">
                <Icon name="captions" size={16} />
                <span>Auto captions in 20 languages</span>
              </div>
              <div className="antigrav-feature">
                <Icon name="layers" size={16} />
                <span>Multi-clip AI Auto Edit</span>
              </div>
            </div>
            <button className="antigrav-btn primary" onClick={handleNext}>
              Start creating <Icon name="arrowRight" size={14} />
            </button>
          </div>
        )}

        {step === 'project' && (
          <div className="antigrav-card antigrav-project">
            <div className="antigrav-step">Step 1 of 2</div>
            <h2>Name your project</h2>
            <p className="antigrav-lead">Give your creation a name before we dive into the editor.</p>
            <div className="antigrav-field">
              <label>Project name</label>
              <input
                className="antigrav-input"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="e.g. Neon Reel, Summer 2025, Brand Intro"
                autoFocus
              />
            </div>
            <div className="antigrav-actions">
              <button className="antigrav-btn ghost" onClick={() => setStep('welcome')}>
                <Icon name="arrowLeft" size={14} /> Back
              </button>
              <button className="antigrav-btn primary" disabled={!projectName.trim()} onClick={handleNext}>
                Next <Icon name="arrowRight" size={14} />
              </button>
            </div>
          </div>
        )}

        {step === 'prompt' && (
          <div className="antigrav-card antigrav-prompt">
            <div className="antigrav-step">Step 2 of 2</div>
            <h2>What should we make?</h2>
            <p className="antigrav-lead">Describe your video in plain English. The AI will plan the edit for you.</p>
            <div className="antigrav-prompt-box">
              <textarea
                className="antigrav-prompt-input"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="e.g. Make a 30-second tech intro for 'Neon Labs' with dark cyan theme, fast cuts, glitch text, and synthwave music"
                rows={4}
                autoFocus
              />
              <div className="antigrav-prompt-glow" />
            </div>
            <div className="antigrav-chips">
              {[
                '30-second tech company intro',
                'Cinematic travel montage',
                'Product launch reveal',
                'Music video lyric visualizer',
              ].map((chip) => (
                <button
                  key={chip}
                  className={`antigrav-chip ${prompt === chip ? 'antigrav-chip-active' : ''}`}
                  onClick={() => setPrompt(chip)}
                >
                  {chip}
                </button>
              ))}
            </div>
            <div className="antigrav-actions">
              <button className="antigrav-btn ghost" onClick={() => setStep('project')}>
                <Icon name="arrowLeft" size={14} /> Back
              </button>
              <button className="antigrav-btn primary" disabled={loading || !prompt.trim()} onClick={handleNext}>
                {loading ? <Icon name="loader" size={14} spin /> : 'Create project'}
                <Icon name="arrowRight" size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="antigrav-footer">
        <span>FrameCut • Antigravity UI</span>
      </div>
    </div>
  )
}
