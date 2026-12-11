import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '../components/Icon'
import { AdminError, adminApi, adminToken, type AdminStatus, type Chat, type StoredMessage } from './adminApi'
import './admin.css'

// One row in the conversation view.
type Item =
  | { kind: 'user'; text: string; turnId?: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; type: string; label: string; status: 'running' | 'ok' | 'error'; summary?: string; output?: string; diff?: { search: string; replace: string }; file?: string }
  | { kind: 'approval'; id: string; command: string; state: 'waiting' | 'allowed' | 'declined' }
  | { kind: 'notice'; text: string }
  | { kind: 'error'; text: string }
  | { kind: 'files'; turnId: string; files: string[] }
  | { kind: 'side_q'; text: string }
  | { kind: 'side_a'; text: string }

// Tool tags are shown as cards, so hide them (and a half-streamed tag) inside the assistant text.
const TOOL_BLOCK = /<(edit_file|write_file)\b[\s\S]*?<\/\1>|<run_command>[\s\S]*?<\/run_command>|<(list_files|read_file|search_code|api_logs)\b[^>]*\/>/g
function visibleText(text: string) {
  let out = text.replace(TOOL_BLOCK, '')
  const open = out.search(/<(edit_file|write_file|run_command|list_files|read_file|search_code|api_logs)\b/)
  if (open >= 0) out = out.slice(0, open)
  return out.replace(/\n{3,}/g, '\n\n').trim()
}

function fromStored(chat: Chat): Item[] {
  const items: Item[] = []
  const undone = new Set(chat.turns.filter((t) => t.undone).map((t) => t.id))
  const turnFiles = new Map(chat.turns.map((t) => [t.id, t.files.map((f) => f.path)]))
  let lastTurn = ''
  const flush = () => {
    const files = turnFiles.get(lastTurn)
    if (lastTurn && files?.length && !undone.has(lastTurn)) items.push({ kind: 'files', turnId: lastTurn, files })
  }
  for (const m of chat.messages as StoredMessage[]) {
    if (m.side) {
      items.push(m.role === 'user' ? { kind: 'side_q', text: m.content } : { kind: 'side_a', text: m.content })
    } else if (m.role === 'user') {
      flush()
      lastTurn = m.turnId ?? ''
      items.push({ kind: 'user', text: m.content, turnId: m.turnId })
    } else if (m.role === 'assistant') {
      const text = visibleText(m.content)
      if (text) items.push({ kind: 'assistant', text })
    } else {
      for (const heading of m.content.match(/^### .+$/gm) ?? []) {
        const [type, ...rest] = heading.slice(4).split(' ')
        if (type === 'automatic') continue
        items.push({ kind: 'tool', type, label: rest.join(' '), status: 'ok', summary: `${type.replace('_', ' ')} ${rest.join(' ')}` })
      }
    }
  }
  flush()
  return items
}

const IS_LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)

export default function AdminChat({ onExit }: { onExit: () => void }) {
  // The agent edits files on the PC it runs on, so the page only works on the local dev site.
  if (!IS_LOCAL) return <AdminOnlyLocal onExit={onExit} />
  return <AdminChatLocal onExit={onExit} />
}

function AdminOnlyLocal({ onExit }: { onExit: () => void }) {
  return (
    <div className="adm adm-login">
      <form onSubmit={(e) => e.preventDefault()}>
        <Icon name="shield" size={28} />
        <h2>Admin runs on your PC</h2>
        <p>
          The admin agent changes FrameCut's code on the computer where it runs, so it isn't available on the live website. On your PC, open the FrameCut folder and run <code>npm run admin</code> and <code>npm run dev</code>, then open:
        </p>
        <code className="adm-local-link">http://localhost:5173/#/admin</code>
        <p>Changes you make there go live on {window.location.hostname} after you push them to GitHub and your host redeploys.</p>
        <div className="adm-row">
          <button type="button" className="adm-btn" onClick={onExit}>
            Back to FrameCut
          </button>
        </div>
      </form>
    </div>
  )
}

function AdminChatLocal({ onExit }: { onExit: () => void }) {
  const [token, setToken] = useState(adminToken.get())
  const [tokenInput, setTokenInput] = useState('')
  const [needsToken, setNeedsToken] = useState(!adminToken.get())
  const [status, setStatus] = useState<AdminStatus | null>(null)
  const [chatId, setChatId] = useState<string | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showThinking, setShowThinking] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const attaching = useRef<string | null>(null)
  const [progress, setProgress] = useState({ startedAt: 0, steps: 0, files: 0, current: '' })
  const [, tick] = useState(0)

  const handleError = useCallback((e: unknown) => {
    if (e instanceof AdminError && e.status === 401) {
      setNeedsToken(true)
      return
    }
    setError((e as Error).message)
  }, [])

  const loadStatus = useCallback(async () => {
    try {
      const s = await adminApi.status()
      setStatus(s)
      setError('')
      return s
    } catch (e) {
      handleError(e)
      return null
    }
  }, [handleError])

  const update = (fn: (items: Item[]) => Item[]) => setItems((prev) => fn(prev))

  /** Builds the handler that turns the agent's live events into conversation items. */
  const makeHandler = () => {
    let raw = ''
    const state = { turnId: '' }
    const onEvent = (event: string, data: Record<string, unknown>) => {
      if (event === 'turn') {
        setProgress({ startedAt: Date.parse(String(data.at)) || Date.now(), steps: 0, files: 0, current: 'Starting…' })
        state.turnId = String(data.turnId)
        update((p) => {
          const copy = [...p]
          for (let i = copy.length - 1; i >= 0; i--) {
            const it = copy[i]
            if (it.kind === 'user') {
              copy[i] = { ...it, turnId: state.turnId }
              break
            }
          }
          return copy
        })
      } else if (event === 'assistant_start') {
        setProgress((p) => ({ ...p, steps: Number(data.step) + 1, current: 'Thinking' }))
        raw = ''
        update((p) => [...p, { kind: 'assistant', text: '' }])
      } else if (event === 'delta') {
        raw += String(data.text)
        const shown = visibleText(raw)
        update((p) => {
          const copy = [...p]
          for (let i = copy.length - 1; i >= 0; i--) {
            const it = copy[i]
            if (it.kind === 'assistant') {
              copy[i] = { ...it, text: shown }
              break
            }
          }
          return copy
        })
      } else if (event === 'thinking') {
        update((p) => {
          const last = p[p.length - 1]
          if (last?.kind === 'thinking') return [...p.slice(0, -1), { ...last, text: last.text + String(data.text) }]
          // keep the empty assistant bubble after the thinking block
          if (last?.kind === 'assistant' && !last.text) {
            const prev = p[p.length - 2]
            if (prev?.kind === 'thinking') return [...p.slice(0, -2), { ...prev, text: prev.text + String(data.text) }, last]
            return [...p.slice(0, -1), { kind: 'thinking', text: String(data.text) }, last]
          }
          return [...p, { kind: 'thinking', text: String(data.text) }]
        })
      } else if (event === 'side_question') {
        update((p) => [...p, { kind: 'side_q', text: String(data.text) }])
      } else if (event === 'side_answer') {
        update((p) => [...p, { kind: 'side_a', text: String(data.text) }])
      } else if (event === 'tool_start') {
        setProgress((p) => ({ ...p, current: `${String(data.type).replace('_', ' ')} ${String(data.label)}`.trim() }))
        update((p) => [...p.filter((it) => !(it.kind === 'assistant' && !it.text)), { kind: 'tool', type: String(data.type), label: String(data.label), status: 'running' }])
      } else if (event === 'tool_end') {
        update((p) => {
          const copy = [...p]
          for (let i = copy.length - 1; i >= 0; i--) {
            const it = copy[i]
            if (it.kind === 'tool' && it.status === 'running' && it.type === data.type) {
              copy[i] = { ...it, status: data.ok ? 'ok' : 'error', summary: String(data.summary ?? ''), output: data.output as string | undefined, diff: data.diff as { search: string; replace: string } | undefined, file: data.file as string | undefined }
              break
            }
          }
          return copy
        })
      } else if (event === 'approval') {
        update((p) => [...p, { kind: 'approval', id: String(data.id), command: String(data.command), state: 'waiting' }])
      } else if (event === 'approval_answered') {
        update((p) => p.map((it) => (it.kind === 'approval' && it.id === data.id ? { ...it, state: data.allow ? 'allowed' : 'declined' } : it)))
      } else if (event === 'files') {
        setProgress((p) => ({ ...p, files: (data.files as string[]).length }))
        update((p) => [...p.filter((it) => !(it.kind === 'files' && it.turnId === data.turnId)), { kind: 'files', turnId: String(data.turnId), files: data.files as string[] }])
      } else if (event === 'notice') {
        update((p) => [...p, { kind: 'notice', text: String(data.text) }])
      } else if (event === 'error') {
        update((p) => [...p, { kind: 'error', text: String(data.message) }])
      }
    }
    return { onEvent, state }
  }

  /** Runs one live stream (a new message, or reconnecting to one already running). */
  const runStream = async (start: (onEvent: (event: string, data: Record<string, unknown>) => void) => Promise<unknown>) => {
    setBusy(true)
    stick.current = true
    const { onEvent, state } = makeHandler()
    try {
      await start(onEvent)
    } catch (e) {
      if (e instanceof AdminError && e.status === 401) setNeedsToken(true)
      else update((p) => [...p, { kind: 'error', text: (e as Error).message }])
    } finally {
      // Move the "files changed" card to the end of the turn and drop empty bubbles.
      update((p) => {
        const files = p.filter((it) => it.kind === 'files' && it.turnId === state.turnId)
        return [...p.filter((it) => !(it.kind === 'assistant' && !it.text) && !(it.kind === 'files' && it.turnId === state.turnId)), ...files]
      })
      setBusy(false)
      loadStatus()
    }
  }

  const openChat = useCallback(
    async (id: string) => {
      try {
        const { chat } = await adminApi.chat(id)
        setChatId(chat.id)
        stick.current = true
        if (chat.running && chat.runningText !== undefined) {
          if (attaching.current === chat.id) return // already reconnected (React dev mode runs effects twice)
          attaching.current = chat.id
          // The agent is still working (the page was probably reloaded by a code change): show what's saved,
          // then reconnect and replay the current message live.
          let cut = chat.messages.length
          for (let i = chat.messages.length - 1; i >= 0; i--) {
            if (chat.messages[i].role === 'user' && chat.messages[i].content === chat.runningText) {
              cut = i
              break
            }
          }
          setItems([...fromStored({ ...chat, messages: chat.messages.slice(0, cut) }), { kind: 'user', text: chat.runningText }])
          try {
            await runStream((onEvent) => adminApi.attach(chat.id, onEvent))
          } finally {
            attaching.current = null
          }
        } else {
          setItems(fromStored(chat))
        }
      } catch (e) {
        handleError(e)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [handleError],
  )

  useEffect(() => {
    if (needsToken) return
    loadStatus().then((s) => {
      if (!s || chatId) return
      // Prefer a chat the agent is still working on, so a page reload drops you straight back into it.
      const target = s.chats.find((c) => c.running) ?? s.chats[0]
      if (target) openChat(target.id)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsToken, token])

  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [busy])

  useEffect(() => {
    if (stick.current) scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [items])

  const send = async (textArg?: string) => {
    const text = (textArg ?? input).trim()
    if (!text) return
    if (busy) {
      // The agent is working: ask it something (or add an instruction) without stopping it.
      if (!chatId) return
      setInput('')
      try {
        await adminApi.ask(chatId, text)
      } catch (e) {
        handleError(e)
        setInput(text)
      }
      return
    }
    setError('')
    let id = chatId
    if (!id) {
      try {
        id = (await adminApi.newChat()).chat.id
        setChatId(id)
      } catch (e) {
        return handleError(e)
      }
    }
    setInput('')
    update((p) => [...p, { kind: 'user', text }])
    const chatToUse = id
    await runStream((onEvent) =>
      adminApi.send(chatToUse, text, onEvent).catch((e) => {
        if (!(e instanceof AdminError) || e.status !== 409) throw e
        // Still busy with the previous message: drop this one and show the work in progress instead.
        setInput(text)
        update((p) => [...p.slice(0, -1), { kind: 'notice', text: 'Still working on your previous message — showing its progress. Send this one when it finishes.' }])
        return adminApi.attach(chatToUse, onEvent)
      }),
    )
  }

  const answer = async (id: string, allow: boolean) => {
    update((p) => p.map((it) => (it.kind === 'approval' && it.id === id ? { ...it, state: allow ? 'allowed' : 'declined' } : it)))
    try {
      await adminApi.approve(id, allow)
    } catch (e) {
      handleError(e)
    }
  }

  const undo = async (turnId: string) => {
    if (!chatId) return
    try {
      const { files } = await adminApi.undo(chatId, turnId)
      update((p) => [...p.filter((it) => !(it.kind === 'files' && it.turnId === turnId)), { kind: 'notice', text: `Undid changes to ${files.join(', ')}.` }])
    } catch (e) {
      handleError(e)
    }
  }

  if (needsToken) {
    return (
      <div className="adm adm-login">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            adminToken.set(tokenInput.trim())
            setToken(tokenInput.trim())
            setNeedsToken(false)
          }}
        >
          <Icon name="shield" size={28} />
          <h2>Admin access</h2>
          <p>
            Run <code>npm run admin</code> in the FrameCut folder and paste the admin token it prints (also saved in <code>.framecut-learning/admin-token.txt</code>).
          </p>
          <input autoFocus value={tokenInput} onChange={(e) => setTokenInput(e.target.value)} placeholder="Admin token" />
          <div className="adm-row">
            <button type="button" className="adm-btn" onClick={onExit}>
              Back
            </button>
            <button className="adm-btn primary" disabled={!tokenInput.trim()}>
              Open admin
            </button>
          </div>
        </form>
      </div>
    )
  }

  return (
    <div className="adm">
      <aside className="adm-side">
        <button className="adm-back" onClick={onExit}>
          <Icon name="arrowLeft" size={15} /> FrameCut
        </button>
        <button
          className="adm-btn primary wide"
          disabled={busy}
          onClick={() => {
            setChatId(null)
            setItems([])
          }}
        >
          <Icon name="plus" size={14} /> New chat
        </button>
        <div className="adm-chats">
          {status?.chats.map((c) => (
            <div key={c.id} className={`adm-chat ${c.id === chatId ? 'active' : ''}`}>
              <button disabled={busy} onClick={() => openChat(c.id)}>
                {c.title}
              </button>
              <button
                className="adm-del"
                title="Delete chat"
                disabled={busy}
                onClick={async () => {
                  await adminApi.deleteChat(c.id).catch(handleError)
                  if (c.id === chatId) {
                    setChatId(null)
                    setItems([])
                  }
                  loadStatus()
                }}
              >
                <Icon name="trash" size={13} />
              </button>
            </div>
          ))}
        </div>
        <div className="adm-side-foot">
          <div className="adm-autonomous" style={{ marginBottom: 12, padding: 10, borderRadius: 8, background: status?.settings.autoRunCommands ? 'rgba(34, 197, 94, 0.15)' : 'rgba(239, 68, 68, 0.1)', border: `1px solid ${status?.settings.autoRunCommands ? '#22c55e' : '#ef4444'}` }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', width: '100%' }}>
              <input
                type="checkbox"
                checked={status?.settings.autoRunCommands ?? false}
                onChange={async (e) => { await adminApi.settings({ autoRunCommands: e.target.checked }).catch(handleError); loadStatus() }}
                style={{ width: 18, height: 18, accentColor: '#22c55e' }}
              />
              <span style={{ fontWeight: 600, color: status?.settings.autoRunCommands ? '#22c55e' : '#ef4444', fontSize: 14 }}>
                {status?.settings.autoRunCommands ? '🤖 Autonomous Mode: ON' : '🤖 Autonomous Mode: OFF'}
              </span>
            </label>
            <small style={{ display: 'block', marginTop: 6, color: '#888', fontSize: 12 }}>
              {status?.settings.autoRunCommands
                ? 'Agent runs fully autonomously — approves all commands, keeps working until done.'
                : 'Agent will ask before running commands.'}
            </small>
          </div>
          <label className="adm-speed">
            Speed
            <select value={status?.settings.speed ?? 'balanced'} onChange={async (e) => { await adminApi.settings({ speed: e.target.value }).catch(handleError); loadStatus() }}>
              {Object.entries(status?.speeds ?? { balanced: 'Balanced' }).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input type="checkbox" checked={showThinking} onChange={(e) => setShowThinking(e.target.checked)} />
            Show the agent's thinking
          </label>
          <button className="adm-link" onClick={() => adminApi.restartApi().then(loadStatus).catch(handleError)}>
            <Icon name="rotate" size={12} /> Restart API server
          </button>
          <small>
            {status ? `${status.model.split('/').pop()} · API ${status.apiRunning ? 'running' : 'stopped'}` : 'connecting…'}
          </small>
        </div>
      </aside>

      <section className="adm-main">
        <div
          className="adm-scroll"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
        >
          {error && <div className="adm-error">{error}</div>}
          {status && !status.configured && <div className="adm-error">NVIDIA_API_KEY is missing in .env, so the agent can't think yet.</div>}
          {!items.length && (
            <div className="adm-empty">
              <Icon name="sparkles" size={30} />
              <h2>Talk to your FrameCut agent</h2>
              <p>Ask anything about the code, or tell it what to build. It edits the project live, checks its work, and restarts the server for you. Every change can be undone.</p>
              <div className="adm-examples">
                {['Explain how the auto-edit pipeline works', 'Add a "whip pan" transition to the auto editor', 'Add a dark/light theme toggle to the landing page', 'What should we build next to get more users?'].map((ex) => (
                  <button key={ex} onClick={() => send(ex)}>
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}
          {items.map((it, i) => (
            <Fragment key={i}>{renderItem(it, { showThinking, answer, undo, busy })}</Fragment>
          ))}
          {busy && items[items.length - 1]?.kind !== 'assistant' && (
            <div className="adm-working">
              <Icon name="loader" size={14} spin /> Working…
            </div>
          )}
        </div>
        {busy && progress.startedAt > 0 && (
          <div className="adm-progress">
            <Icon name="loader" size={13} spin />
            <b>Working</b>
            <span>Step {progress.steps}</span>
            <span>{formatElapsed(Date.now() - progress.startedAt)}</span>
            {progress.files > 0 && <span>{progress.files} file{progress.files === 1 ? '' : 's'} changed</span>}
            <em>{progress.current}</em>
          </div>
        )}
        <form
          className="adm-input"
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
        >
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send()
              }
            }}
            placeholder={busy ? 'Ask how it’s going, or add an instruction — the agent keeps working (Enter to send)' : 'Tell the agent what to change or ask it anything (Enter to send, Shift+Enter for a new line)'}
            rows={2}
          />
          {busy && (
            <button type="button" className="adm-btn" onClick={() => chatId && adminApi.stop(chatId)}>
              <Icon name="x" size={14} /> Stop
            </button>
          )}
          <button className="adm-btn primary" disabled={!input.trim()}>
            <Icon name="arrowUp" size={14} /> {busy ? 'Ask' : 'Send'}
          </button>
        </form>
      </section>
    </div>
  )
}

function renderItem(it: Item, ctx: { showThinking: boolean; answer: (id: string, allow: boolean) => void; undo: (turnId: string) => void; busy: boolean }): ReactNode {
  switch (it.kind) {
    case 'user':
      return <div className="adm-msg user">{it.text}</div>
    case 'assistant':
      return it.text ? <div className="adm-msg bot">{markdown(it.text)}</div> : null
    case 'thinking':
      return ctx.showThinking ? (
        <details className="adm-think" open>
          <summary>Thinking</summary>
          <pre>{it.text}</pre>
        </details>
      ) : null
    case 'tool':
      return <ToolCard item={it} />
    case 'approval':
      return (
        <div className="adm-approval">
          <div>
            <Icon name="alert" size={14} /> The agent wants to run:
          </div>
          <code>{it.command}</code>
          {it.state === 'waiting' ? (
            <div className="adm-row">
              <button className="adm-btn" onClick={() => ctx.answer(it.id, false)}>
                Don’t run
              </button>
              <button className="adm-btn primary" onClick={() => ctx.answer(it.id, true)}>
                Run it
              </button>
            </div>
          ) : (
            <small>{it.state === 'allowed' ? 'Allowed' : 'Declined'}</small>
          )}
        </div>
      )
    case 'files':
      return (
        <div className="adm-files">
          <Icon name="layers" size={14} /> Changed {it.files.length} file{it.files.length === 1 ? '' : 's'}: {it.files.join(', ')}
          <button className="adm-link" disabled={ctx.busy} onClick={() => ctx.undo(it.turnId)}>
            <Icon name="undo" size={12} /> Undo these changes
          </button>
        </div>
      )
    case 'side_q':
      return <div className="adm-msg user side">{it.text}</div>
    case 'side_a':
      return (
        <div className="adm-side-a">
          <Icon name="zap" size={13} /> <div>{markdown(it.text)}</div>
        </div>
      )
    case 'notice':
      return <div className="adm-notice">{markdown(it.text)}</div>
    case 'error':
      return <div className="adm-error">{it.text}</div>
  }
}

const TOOL_ICONS: Record<string, Parameters<typeof Icon>[0]['name']> = {
  read_file: 'eye',
  list_files: 'folder',
  search_code: 'zoomIn',
  edit_file: 'scissors',
  write_file: 'plus',
  run_command: 'zap',
  api_logs: 'rows',
  check: 'shield',
  restart: 'rotate',
}

function ToolCard({ item }: { item: Extract<Item, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  const expandable = Boolean(item.diff || item.output)
  return (
    <div className={`adm-tool ${item.status}`}>
      <button className="adm-tool-head" onClick={() => expandable && setOpen(!open)}>
        {item.status === 'running' ? <Icon name="loader" size={13} spin /> : <Icon name={TOOL_ICONS[item.type] ?? 'sliders'} size={13} />}
        <span>{item.status === 'running' ? `${item.type.replace('_', ' ')} ${item.label}` : item.summary || item.label}</span>
        {expandable && <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} />}
      </button>
      {open && item.diff && (
        <div className="adm-diff">
          {item.diff.search && <pre className="del">{item.diff.search}</pre>}
          <pre className="add">{item.diff.replace}</pre>
        </div>
      )}
      {open && item.output && <pre className="adm-out">{item.output}</pre>}
    </div>
  )
}

// ------------------------------------------------------------------ tiny Markdown renderer

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const t = m[0]
    if (t.startsWith('`')) out.push(<code key={m.index}>{t.slice(1, -1)}</code>)
    else if (t.startsWith('**')) out.push(<strong key={m.index}>{t.slice(2, -2)}</strong>)
    else {
      const [, label, href] = t.match(/\[([^\]]+)\]\(([^)]+)\)/) ?? []
      out.push(
        <a key={m.index} href={href} target="_blank" rel="noreferrer">
          {label}
        </a>,
      )
    }
    last = m.index + t.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function markdown(text: string): ReactNode {
  const blocks: ReactNode[] = []
  const lines = text.split('\n')
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.startsWith('```')) {
      const code: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++])
      i++
      blocks.push(<pre key={i} className="adm-code">{code.join('\n')}</pre>)
      continue
    }
    if (/^#{1,4} /.test(line)) {
      blocks.push(<h4 key={i}>{inline(line.replace(/^#+ /, ''))}</h4>)
      i++
      continue
    }
    if (/^\s*([-*]|\d+\.) /.test(line)) {
      const ordered = /^\s*\d+\./.test(line)
      const list: string[] = []
      while (i < lines.length && /^\s*([-*]|\d+\.) /.test(lines[i])) list.push(lines[i++].replace(/^\s*([-*]|\d+\.) /, ''))
      const items = list.map((l, j) => <li key={j}>{inline(l)}</li>)
      blocks.push(ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>)
      continue
    }
    if (!line.trim()) {
      i++
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !lines[i].startsWith('```') && !/^#{1,4} /.test(lines[i]) && !/^\s*([-*]|\d+\.) /.test(lines[i])) para.push(lines[i++])
    blocks.push(<p key={i}>{inline(para.join(' '))}</p>)
  }
  return blocks
}

function formatElapsed(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const sec = total % 60
  return `${m}:${String(sec).padStart(2, '0')}`
}
