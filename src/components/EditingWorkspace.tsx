import { useCallback, useEffect, useState } from 'react'
import { Icon } from './Icon'
import { WorkflowDetectionResult } from './WorkflowDetector'

export interface EditingWorkspaceProps {
  prompt: string
  detection: WorkflowDetectionResult
  onBack: () => void
}

export function EditingWorkspace({ prompt, detection, onBack }: EditingWorkspaceProps) {
  const [agentActivities, setAgentActivities] = useState<{ id: string; status: 'thinking' | 'working' | 'done' | 'error'; title: string; description?: string; progress?: number }[]>([])
  const [mediaFiles, setMediaFiles] = useState<{ name: string; type: 'video' | 'image' }[]>([])
  const [previewReady, setPreviewReady] = useState(false)
  const [isProcessing, setIsProcessing] = useState(false)

  const startEditing = useCallback(() => {
    setIsProcessing(true)
    const steps = [
      { id: 'analyze', title: 'Analyzing uploaded footage', status: 'working' as const, description: 'Scanning scenes, waveform and pauses' },
      { id: 'select', title: 'Selecting best clips', status: 'thinking' as const, description: 'Choosing the strongest shots' },
      { id: 'arrange', title: 'Building timeline', status: 'thinking' as const, description: 'Arranging scenes in order' },
      { id: 'transitions', title: 'Applying transitions', status: 'thinking' as const, description: 'Adding smooth cuts and fades' },
      { id: 'color', title: 'Color grading', status: 'thinking' as const, description: 'Cinematic color treatment' },
      { id: 'audio', title: 'Adding background music', status: 'thinking' as const, description: 'Ducking music under speech' },
      { id: 'titles', title: 'Generating titles', status: 'thinking' as const, description: 'Animated text overlays' },
      { id: 'render', title: 'Rendering preview', status: 'thinking' as const, description: 'Final MP4 output' },
    ]
    setAgentActivities(steps)

    let index = 0
    const interval = setInterval(() => {
      if (index >= steps.length) {
        clearInterval(interval)
        setIsProcessing(false)
        setPreviewReady(true)
        return
      }
      setAgentActivities((prev) => prev.map((a, i) => {
        if (i <= index) return { ...a, status: 'done' }
        if (i === index + 1) return { ...a, status: 'working' }
        return a
      }))
      index++
    }, 1200)

    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    if (!isProcessing) return
    const cleanup = startEditing()
    return () => {
      if (typeof cleanup === 'function') cleanup()
    }
  }, [isProcessing, startEditing])

  const handleAddMedia = useCallback(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'video/*,image/*'
    input.multiple = true
    input.onchange = (e: Event) => {
      const target = e.target as HTMLInputElement
      const files = Array.from(target.files ?? [])
      setMediaFiles((prev) => [...prev, ...files.map((f: File) => ({ name: f.name, type: f.type.startsWith('video') ? 'video' : 'image' } as { name: string; type: 'video' | 'image' }))])
    }
    input.click()
  }, [])

  return (
    <div className="fc-editing-workspace">
      <div className="fc-editing-header">
        <div className="fc-editing-project">
          <Icon name="film" size={16} />
          <span>Project: {prompt.slice(0, 40)}…</span>
        </div>
        <div className="fc-editing-actions">
          <button className="fc-btn ghost" onClick={onBack}>
            <Icon name="arrowLeft" size={14} /> Back
          </button>
          <button className="fc-btn primary" disabled={!previewReady}>
            <Icon name="download" size={14} /> Export
          </button>
        </div>
      </div>

      <div className="fc-editing-body">
        <aside className="fc-editing-sidebar">
          <div className="fc-media-section">
            <h4>Media Assets</h4>
            <div className="fc-media-grid">
              {mediaFiles.length > 0 ? mediaFiles.map((m) => (
                <div key={m.name} className="fc-media-item">
                  <div className={`fc-media-thumb ${m.type}`}>
                    <Icon name={m.type === 'video' ? 'video' : 'image'} size={20} />
                  </div>
                  <span className="fc-media-name">{m.name}</span>
                </div>
              )) : (
                <div className="fc-media-empty">
                  <Icon name="cloudUpload" size={20} />
                  <p>No media uploaded yet</p>
                </div>
              )}
            </div>
            <button className="fc-btn add-media" onClick={handleAddMedia}>
            <Icon name="plus" size={14} /> Add Media
            </button>
          </div>
        </aside>

        <main className="fc-editing-main">
          <div className="fc-preview-canvas">
            <div className="fc-preview-placeholder">
              {previewReady ? (
                <div className="fc-preview-ready">
                  <Icon name="play" size={48} />
                  <p>Preview ready — {detection.reasoning}</p>
                </div>
              ) : isProcessing ? (
                <div className="fc-preview-processing">
                  <Icon name="loader" size={32} spin />
                  <p>AI agent is building your edit…</p>
                </div>
              ) : (
                <div className="fc-preview-empty">
                  <Icon name="sparkles" size={48} />
                  <p>Describe your video to begin</p>
                </div>
              )}
            </div>
          </div>
        </main>

        <aside className="fc-editing-agent">
          <div className="fc-agent-card">
            <h4>AI Agent Activity</h4>
            <div className="fc-agent-activities">
              {agentActivities.map((a) => (
                <div key={a.id} className={`fc-agent-activity ${a.status}`}>
                  <span className="fc-activity-dot" style={{ backgroundColor: a.status === 'done' ? 'var(--fc-success)' : a.status === 'working' ? 'var(--fc-accent)' : 'var(--fc-text-muted)' }} />
                  <div>
                    <div className="fc-activity-title">{a.title}</div>
                    {a.description && <div className="fc-activity-desc">{a.description}</div>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  )
}
