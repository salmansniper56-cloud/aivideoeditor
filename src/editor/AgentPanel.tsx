import { useEffect, useRef, useState } from 'react'
import { Icon, type IconName } from '../components/Icon'
import NimSkillsPanel from './NimSkillsPanel'
import type { AgentStep, ChatMessage, MediaKind, Quality } from '../lib/types'

type AgentMessage = Extract<ChatMessage, { role: 'agent' }>

interface SpeechRecognitionLike {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onend: (() => void) | null
  onerror: (() => void) | null
  start(): void
  stop(): void
}

type RecognitionConstructor = new () => SpeechRecognitionLike

const Recognition: RecognitionConstructor | undefined =
  typeof window === 'undefined'
    ? undefined
    : ((window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: RecognitionConstructor }).webkitSpeechRecognition)

const QUICK_ACTIONS: Record<MediaKind, { icon: IconName; label: string }[]> = {
  video: [
    { icon: 'scissors', label: 'Remove the pauses' },
    { icon: 'scissors', label: 'Remove filler words' },
    { icon: 'captions', label: 'Add bold captions' },
    { icon: 'crop', label: 'Make it vertical for Reels' },
    { icon: 'eye', label: 'Track the face in vertical video' },
    { icon: 'film', label: 'Cut it to the best 30 seconds' },
    { icon: 'zoomIn', label: 'Add punch-in zooms' },
    { icon: 'palette', label: 'Give it a cinematic look' },
    { icon: 'audioLines', label: 'Clean up the audio' },
    { icon: 'zap', label: 'Make it viral' },
  ],
  image: [
    { icon: 'palette', label: 'Give it a cinematic look' },
    { icon: 'sparkles', label: 'Enhance the colors' },
    { icon: 'image', label: 'Make it black and white' },
    { icon: 'crop', label: 'Crop it for Instagram 4:5' },
    { icon: 'type', label: 'Add a title' },
  ],
}

function useElapsed(startedAt: number, finishedAt?: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (finishedAt) return
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [finishedAt])
  return Math.max(0, Math.round(((finishedAt ?? now) - startedAt) / 1000))
}

function StepIcon({ status }: { status: AgentStep['status'] }) {
  if (status === 'running') return <Icon name="loader" size={13} spin />
  if (status === 'done') return <Icon name="check" size={13} />
  if (status === 'failed') return <Icon name="alert" size={13} />
  if (status === 'skipped') return <Icon name="chevronRight" size={13} />
  if (status === 'cancelled') return <Icon name="x" size={13} />
  return <i className="step-dot" />
}

function AgentMessageView({ message, onChip, busy }: { message: AgentMessage; onChip: (chip: string) => void; busy: boolean }) {
  const working = message.status === 'working'
  const [open, setOpen] = useState(working)
  const elapsed = useElapsed(message.startedAt, message.finishedAt)
  useEffect(() => setOpen(working), [working])

  return (
    <div className={`agent-msg${message.status === 'error' ? ' error' : message.status === 'cancelled' ? ' cancelled' : ''}`}>
      <div className="agent-msg-head">
        <span className="agent-dot">
          <Icon name="sparkles" size={11} />
        </span>
        <b>FrameCut</b>
      </div>
      {message.heading && <p className="agent-heading">{message.heading}</p>}
      {message.steps.length > 0 && (
        <div className="agent-steps">
          <button className="steps-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
            {working && <Icon name="loader" size={13} spin />}
            <span>{working ? `${message.groupLabel} · ${elapsed}s` : message.groupLabel}</span>
            <Icon name="chevronRight" size={14} className={open ? 'rotated' : undefined} />
          </button>
          {open && (
            <ol className="step-list">
              {message.steps.map((step) => (
                <li key={step.id} className={`step ${step.status}`}>
                  <span className="step-icon">
                    <StepIcon status={step.status} />
                  </span>
                  <div>
                    <span>{step.label}</span>
                    {step.detail && <small>{step.detail}</small>}
                  </div>
                </li>
              ))}
            </ol>
          )}
          {!working && <p className="worked">{elapsed <= 1 ? 'Worked briefly' : `Worked for ${elapsed}s`}</p>}
        </div>
      )}
      {message.summary && <p className="agent-summary">{message.summary}</p>}
      {message.chips && message.chips.length > 0 && (
        <div className="chips">
          {message.chips.map((chip) => (
            <button key={chip} onClick={() => onChip(chip)} disabled={busy}>
              {chip}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

interface AgentPanelProps {
  messages: ChatMessage[]
  working: boolean
  ready: boolean
  kind: MediaKind | null
  quality: Quality
  onQuality: (quality: Quality) => void
  onSend: (text: string) => void
  onCancel: () => void
  onReplace: (file: File) => void
  onNewProject: () => void
}

export default function AgentPanel({ messages, working, ready, kind, quality, onQuality, onSend, onCancel, onReplace, onNewProject }: AgentPanelProps) {
  const [text, setText] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [listening, setListening] = useState(false)
  const [nimSkillsOpen, setNimSkillsOpen] = useState(false)
  const threadRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const recognition = useRef<SpeechRecognitionLike | null>(null)
  const canSend = ready && !working && text.trim().length > 0

  useEffect(() => {
    const thread = threadRef.current
    if (thread) thread.scrollTo({ top: thread.scrollHeight, behavior: 'smooth' })
  }, [messages])

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = `${Math.min(160, input.scrollHeight)}px`
  }, [text])

  useEffect(() => () => recognition.current?.stop(), [])

  const send = (value = text) => {
    if (!ready || working || !value.trim()) return
    onSend(value.trim())
    setText('')
    setMenuOpen(false)
  }

  const toggleDictation = () => {
    if (!Recognition) return
    if (listening) {
      recognition.current?.stop()
      return
    }
    const base = text ? `${text.trim()} ` : ''
    const session = new Recognition()
    session.lang = navigator.language || 'en-US'
    session.interimResults = true
    session.continuous = false
    session.onresult = (event) => {
      let spoken = ''
      for (let i = 0; i < event.results.length; i++) spoken += event.results[i][0].transcript
      setText(base + spoken)
    }
    session.onend = () => setListening(false)
    session.onerror = () => setListening(false)
    recognition.current = session
    setListening(true)
    session.start()
  }

  return (
    <aside className="agent">
      <header className="agent-head">
        <div className="agent-title">
          <span className="agent-badge">
            <Icon name="sparkles" size={13} />
          </span>
          <div>
            <b>FrameCut Agent</b>
            <small>
              <i className={working ? 'busy' : ''} />
              {working ? 'Editing your project' : ready ? 'Ready' : 'Preparing'}
            </small>
          </div>
        </div>
        <button className="ghost-button" onClick={onNewProject}>
          <Icon name="plus" size={14} />
          New project
        </button>
      </header>

      <div className="agent-thread" ref={threadRef}>
        {messages.map((message) =>
          message.role === 'user' ? (
            <div key={message.id} className="user-msg">
              {message.attachment && (
                <div className="attachment">
                  <span className="attachment-thumb" style={message.attachment.thumb ? { backgroundImage: `url(${message.attachment.thumb})` } : undefined}>
                    {!message.attachment.thumb && <Icon name={kind === 'image' ? 'image' : 'video'} />}
                  </span>
                  <p>
                    <b>{message.attachment.name}</b>
                    <small>{message.attachment.meta}</small>
                  </p>
                </div>
              )}
              <p>{message.text}</p>
            </div>
          ) : (
            <AgentMessageView key={message.id} message={message} busy={working || !ready} onChip={(chip) => send(chip)} />
          ),
        )}
      </div>

      <div className="composer-wrap">
        {menuOpen && kind && (
          <div className="quick-menu" role="menu">
            <p>Quick actions</p>
            {QUICK_ACTIONS[kind].map((action) => (
              <button key={action.label} role="menuitem" onClick={() => send(action.label)} disabled={!ready || working}>
                <Icon name={action.icon} size={15} />
                {action.label}
              </button>
            ))}
          </div>
        )}
        <div className="composer">
          <div className="composer-top">
            <span className="model-chip">Semantic editor · Local</span>
            <button className="nim-skills-trigger" onClick={() => setNimSkillsOpen(true)}>
              <Icon name="sparkles" size={13} />
              NIM photo skills
            </button>
          </div>
          <textarea
            ref={inputRef}
            rows={1}
            value={text}
            disabled={!ready}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                send()
              }
            }}
            placeholder={ready ? (kind === 'image' ? 'Describe the look you want…' : 'Ask for an edit — e.g. remove pauses and add captions') : 'Analyzing your media…'}
          />
          <div className="composer-bar">
            <button className="round-button" title="Replace media" onClick={() => fileRef.current?.click()}>
              <Icon name="plus" />
            </button>
            <button className={`round-button${menuOpen ? ' on' : ''}`} title="Quick actions" onClick={() => setMenuOpen(!menuOpen)} disabled={!kind}>
              <Icon name="wand" />
            </button>
            <div className="composer-spacer" />
            <label className="quality-select" title="Export quality">
              <select value={quality} onChange={(event) => onQuality(event.target.value as Quality)}>
                <option value="draft">Draft</option>
                <option value="hd">HD</option>
                <option value="ultra">Ultra</option>
              </select>
              <Icon name="chevronDown" size={13} />
            </label>
            {Recognition && (
              <button className={`round-button${listening ? ' live' : ''}`} title={listening ? 'Stop dictation' : 'Dictate'} onClick={toggleDictation}>
                <Icon name="mic" />
              </button>
            )}
            {working ? (
              <button className="cancel-task-button" title="Cancel current action" onClick={onCancel}>
                <Icon name="x" size={14} />
                Cancel
              </button>
            ) : (
              <button className="send-button" title="Send" disabled={!canSend} onClick={() => send()}>
                <Icon name="arrowUp" />
              </button>
            )}
          </div>
        </div>
        <p className="composer-note">{working ? 'An action is running · Cancel any time' : 'Edits run on your device · Shift + Enter for a new line'}</p>
      </div>
      <input
        ref={fileRef}
        type="file"
        className="hidden"
        accept="video/*,image/*"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) onReplace(file)
          event.target.value = ''
        }}
      />
      {nimSkillsOpen && <NimSkillsPanel kind={kind} onClose={() => setNimSkillsOpen(false)} />}
    </aside>
  )
}
