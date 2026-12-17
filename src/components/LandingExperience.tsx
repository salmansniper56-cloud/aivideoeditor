import { useCallback, useState } from 'react'
import { Icon } from './Icon'

export interface LandingExperienceProps {
  onStart: () => void
  onExplore: () => void
}

export function LandingExperience({ onStart, onExplore }: LandingExperienceProps) {
  const [particles, setParticles] = useState<{ x: number; y: number; size: number; delay: number; duration: number; opacity: number }[]>([])

  useCallback(() => {
    const list: typeof particles = []
    for (let i = 0; i < 40; i++) {
      list.push({
        x: Math.random() * 100,
        y: Math.random() * 100,
        size: 4 + Math.random() * 12,
        delay: Math.random() * 8,
        duration: 15 + Math.random() * 25,
        opacity: 0.3 + Math.random() * 0.5,
      })
    }
    setParticles(list)
  }, [])

  return (
    <div className="fc-landing">
      <div className="fc-landing-bg">
        <div className="fc-orb orb-1" />
        <div className="fc-orb orb-2" />
        <div className="fc-orb orb-3" />
      </div>
      <div className="fc-landing-particles">
        {particles.map((p, i) => (
          <div
            key={i}
            className="fc-particle"
            style={{
              left: `${p.x}%`,
              top: `${p.y}%`,
              width: `${p.size}px`,
              height: `${p.size}px`,
              animationDelay: `${p.delay}s`,
              animationDuration: `${p.duration}s`,
              opacity: String(p.opacity),
            }}
          />
        ))}
      </div>

      <nav className="fc-landing-nav">
        <div className="fc-landing-logo">
          <Icon name="scissors" size={18} />
          <span>FrameCut<b>AI</b></span>
        </div>
        <div className="fc-landing-nav-links">
          <a href="#" className="active">Home</a>
          <a href="#">Showcase</a>
          <a href="#">How it works</a>
        </div>
        <button className="fc-btn primary" onClick={onStart}>
          Start Creating <Icon name="arrowRight" size={14} />
        </button>
      </nav>

      <main className="fc-landing-main">
        <div className="fc-landing-content">
          <div className="fc-landing-pill">
            <Icon name="sparkles" size={14} />
            <span>Prompt-driven AI video editor</span>
          </div>
          <h1>
            Your Imagination.<br />
            <span className="fc-gradient-text">Our Intelligence.</span>
          </h1>
          <p className="fc-landing-lead">
            Meet your AI creative studio. Describe your vision, and watch it come to life.
          </p>
          <div className="fc-landing-actions">
            <button className="fc-btn primary large" onClick={onStart}>
              Start Creating <Icon name="arrowRight" size={16} />
            </button>
            <button className="fc-btn ghost large" onClick={onExplore}>
              Explore Features <Icon name="chevronRight" size={14} />
            </button>
          </div>
          <div className="fc-landing-features">
            <div className="fc-feature">
              <Icon name="wand" size={16} />
              <div>
                <div className="fc-feature-title">Prompt-first</div>
                <div className="fc-feature-desc">Edit in plain English</div>
              </div>
            </div>
            <div className="fc-feature">
              <Icon name="captions" size={16} />
              <div>
                <div className="fc-feature-title">Auto captions</div>
                <div className="fc-feature-desc">Word-timed, 20 languages</div>
              </div>
            </div>
            <div className="fc-feature">
              <Icon name="shield" size={16} />
              <div>
                <div className="fc-feature-title">Private</div>
                <div className="fc-feature-desc">Processed on your device</div>
              </div>
            </div>
          </div>
        </div>

        <div className="fc-landing-visual">
          <div className="fc-visual-card">
            <div className="fc-visual-frame">
              <div className="fc-visual-play">
                <Icon name="play" size={24} />
              </div>
              <div className="fc-visual-grid">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => (
                  <div key={i} className="fc-visual-cell" />
                ))}
              </div>
            </div>
            <div className="fc-visual-label">AI Composition Preview</div>
          </div>
        </div>
      </main>
    </div>
  )
}
