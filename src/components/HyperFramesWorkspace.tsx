import { useCallback, useEffect, useState } from 'react'
import { Icon } from './Icon'

export interface HyperFramesWorkspaceProps {
  prompt: string
  onBack: () => void
}

export function HyperFramesWorkspace({ prompt, onBack }: HyperFramesWorkspaceProps) {
  const [scenes, setScenes] = useState<{ id: string; title: string; description: string; status: 'pending' | 'generating' | 'done' }[]>([])
  const [isGenerating, setIsGenerating] = useState(false)
  const [previewReady, setPreviewReady] = useState(false)

  const generateComposition = useCallback(() => {
    setIsGenerating(true)
    const initialScenes = [
      { id: 's1', title: 'Opening Shot', description: 'Establishing the futuristic sports car', status: 'pending' as const },
      { id: 's2', title: 'Hero Reveal', description: 'Close-up on design details', status: 'pending' as const },
      { id: 's3', title: 'Motion Sequence', description: 'Dynamic driving shots', status: 'pending' as const },
      { id: 's4', title: 'Product Close-up', description: 'Feature highlights', status: 'pending' as const },
      { id: 's5', title: 'Call to Action', description: 'Brand logo and tagline', status: 'pending' as const },
    ]
    setScenes(initialScenes)

    let index = 0
    const interval = setInterval(() => {
      if (index >= initialScenes.length) {
        clearInterval(interval)
        setIsGenerating(false)
        setPreviewReady(true)
        return
      }
      setScenes((prev) => prev.map((s, i) => (i === index ? { ...s, status: 'generating' } : i < index ? { ...s, status: 'done' } : s)))
      index++
    }, 1000)

    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    if (!isGenerating) return
    const cleanup = generateComposition()
    return () => {
      if (typeof cleanup === 'function') cleanup()
    }
  }, [isGenerating, generateComposition])

  return (
    <div className="fc-hyperframes-workspace">
      <div className="fc-hyperframes-header">
        <div className="fc-hyperframes-project">
          <Icon name="zap" size={16} />
          <span>HyperFrames: {prompt.slice(0, 40)}…</span>
        </div>
        <div className="fc-hyperframes-actions">
          <button className="fc-btn ghost" onClick={onBack}>
            <Icon name="arrowLeft" size={14} /> Back
          </button>
          <button className="fc-btn primary" disabled={!previewReady}>
            <Icon name="download" size={14} /> Export
          </button>
        </div>
      </div>

      <div className="fc-hyperframes-body">
        <aside className="fc-storyboard-panel">
          <h4>Storyboard</h4>
          <div className="fc-storyboard-list">
            {scenes.map((scene) => (
              <div key={scene.id} className={`fc-storyboard-item ${scene.status}`}>
                <div className="fc-storyboard-thumb">
                  <Icon name={scene.status === 'done' ? 'film' : scene.status === 'generating' ? 'loader' : 'sparkles'} size={16} spin={scene.status === 'generating'} />
                </div>
                <div className="fc-storyboard-info">
                  <div className="fc-storyboard-title">{scene.title}</div>
                  <div className="fc-storyboard-desc">{scene.description}</div>
                </div>
                <span className={`fc-storyboard-status ${scene.status}`}>{scene.status}</span>
              </div>
            ))}
          </div>
        </aside>

        <main className="fc-hyperframes-main">
          <div className="fc-composition-preview">
            <div className="fc-composition-placeholder">
              {previewReady ? (
                <div className="fc-composition-ready">
                  <Icon name="play" size={48} />
                  <p>HyperFrames composition ready</p>
                </div>
              ) : isGenerating ? (
                <div className="fc-composition-generating">
                  <Icon name="loader" size={32} spin />
                  <p>Building programmatic video…</p>
                </div>
              ) : (
                <div className="fc-composition-empty">
                  <Icon name="zap" size={48} />
                  <p>Describe your video to generate</p>
                </div>
              )}
            </div>
          </div>
        </main>

        <aside className="fc-hyperframes-controls">
          <h4>Creative Controls</h4>
          <div className="fc-control-group">
            <label>Animation Style</label>
            <select className="fc-select">
              <option>Cinematic</option>
              <option>Fast-paced</option>
              <option>Minimal</option>
              <option>Glitch</option>
            </select>
          </div>
          <div className="fc-control-group">
            <label>Typography</label>
            <select className="fc-select">
              <option>Modern Sans</option>
              <option>Bold Display</option>
              <option>Monospace</option>
              <option>Elegant Serif</option>
            </select>
          </div>
          <div className="fc-control-group">
            <label>Color Palette</label>
            <select className="fc-select">
              <option>Neon Cyber</option>
              <option>Cinematic Gold</option>
              <option>Cool Blue</option>
              <option>Warm Sunset</option>
            </select>
          </div>
        </aside>
      </div>
    </div>
  )
}
