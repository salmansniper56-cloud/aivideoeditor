import { useCallback, useState } from 'react'
import { Icon } from './Icon'
import { PromptInterface } from './PromptInterface'
import { AgentActivityPanel, type AgentActivity } from './AgentActivityPanel'
import { detectWorkflow, type WorkflowDetectionResult, type WorkflowMode } from './WorkflowDetector'
import { EditingWorkspace } from './EditingWorkspace'
import { HyperFramesWorkspace } from './HyperFramesWorkspace'

export interface CreativeWorkspaceProps {
  onExit: () => void
}

export function CreativeWorkspace({ onExit }: CreativeWorkspaceProps) {
  const [phase, setPhase] = useState<'prompt' | 'processing' | 'workspace'>('prompt')
  const [prompt, setPrompt] = useState('')
  const [detection, setDetection] = useState<WorkflowDetectionResult | null>(null)
  const [agentActivities, setAgentActivities] = useState<AgentActivity[]>([])
  const [attachments, setAttachments] = useState<File[]>([])
  const [mode, setMode] = useState<WorkflowMode>('unknown')

  const handlePromptSubmit = useCallback(async (text: string, files: File[]) => {
    setPrompt(text)
    setAttachments(files)
    setPhase('processing')

    const result = detectWorkflow(text)
    setDetection(result)
    setMode(result.mode)

    setAgentActivities([
      { id: 'a1', status: 'thinking', title: 'Understanding your creative direction', description: 'Analyzing your prompt and media' },
    ])

    setTimeout(() => {
      setAgentActivities([
        { id: 'a1', status: 'done', title: 'Understanding your creative direction', description: 'Analyzing your prompt and media' },
        { id: 'a2', status: 'working', title: `Preparing ${result.mode} workspace`, description: result.reasoning },
      ])
      setTimeout(() => {
        setPhase('workspace')
      }, 1500)
    }, 1500)
  }, [])

  if (phase === 'prompt') {
    return (
      <div className="fc-creative-prompt-phase">
        <div className="fc-creative-bg">
          <div className="fc-orb orb-1" />
          <div className="fc-orb orb-2" />
          <div className="fc-orb orb-3" />
        </div>
        <div className="fc-creative-content">
          <div className="fc-creative-card">
            <div className="fc-creative-badge">
              <Icon name="sparkles" size={20} />
              <span>FrameCut AI</span>
            </div>
            <h1>Your Imagination.<br /><span className="fc-gradient-text">Our Intelligence.</span></h1>
            <p className="fc-creative-lead">
              Meet your AI creative studio. Describe your vision, and watch it come to life.
            </p>
            <PromptInterface
              placeholder="Describe what you want to create…"
              onSend={handlePromptSubmit}
              attachments={attachments}
              onAttachChange={setAttachments}
            />
            <div className="fc-creative-examples">
              {[
                'Edit this car video into a cinematic advertisement.',
                'Create a 30-second Instagram Reel using these clips.',
                'Generate a futuristic car commercial using HyperFrames.',
                'Add subtitles, transitions, background music and color grading.',
                'Create a product advertisement with animated text.',
              ].map((ex) => (
                <button key={ex} className="fc-example-chip" onClick={() => handlePromptSubmit(ex, [])}>
                  {ex}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (phase === 'processing') {
    return (
      <div className="fc-creative-processing-phase">
        <div className="fc-creative-bg">
          <div className="fc-orb orb-1" />
          <div className="fc-orb orb-2" />
        </div>
        <div className="fc-creative-content">
          <div className="fc-creative-card">
            <div className="fc-creative-badge">
              <Icon name="zap" size={20} />
              <span>AI Agent Working</span>
            </div>
            <h2>Preparing your workspace…</h2>
            <p className="fc-creative-lead">{detection?.reasoning ?? 'Analyzing your request…'}</p>
            <AgentActivityPanel activities={agentActivities} />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="fc-creative-workspace-phase">
      <div className="fc-workspace-header">
        <button className="fc-btn ghost" onClick={onExit}>
          <Icon name="arrowLeft" size={14} /> Back to Home
        </button>
        <div className="fc-workspace-title">
          <span className="fc-mode-badge">{mode}</span>
          <span>{prompt.slice(0, 60)}…</span>
        </div>
      </div>

      <div className="fc-workspace-body">
        {mode === 'hyperframes' ? (
          <HyperFramesWorkspace prompt={prompt} onBack={() => setPhase('prompt')} />
        ) : (
          <EditingWorkspace prompt={prompt} detection={detection!} onBack={() => setPhase('prompt')} />
        )}
      </div>
    </div>
  )
}
