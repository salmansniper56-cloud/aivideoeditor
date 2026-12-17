import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { markdownToHtml, splitSegments } from './markdown'
import './chat.css'

type ToolEvent = { id: string; name: string; input: Record<string, unknown>; status: 'running' | 'done'; summary?: string; sources?: { title: string; url: string }[] }
type Msg = { id: string; role: 'user' | 'assistant'; content: string; images?: string[]; files?: string[]; thinking?: string; tools?: ToolEvent[]; error?: string; streaming?: boolean }
type Chat = { id: string; title: string; messages: Msg[]; updated: number }
type ArtifactRef = { msgId: string; index: number }

const STORE = 'salmanai.chats.v1'
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
const MODELS = [
  { id: 'ultra', name: 'Nemotron Ultra', desc: 'Most capable, for hard tasks' },
  { id: 'fast', name: 'Nemotron Lightning', desc: 'Fastest, for everyday tasks' },
]
const SUGGESTIONS = [
  { icon: 'sparkles', label: 'Write', prompt: 'Write a catchy Instagram caption for a new car launch reel' },
  { icon: 'layers', label: 'Code', prompt: 'Build a modern landing page for a coffee shop as one HTML file' },
  { icon: 'zoomIn', label: 'Research', prompt: 'Search the web: what are the latest AI video generation models this month?' },
  { icon: 'film', label: 'Video ideas', prompt: 'Give me 5 viral Reel ideas for a Suzuki dealership' },
] as const
const PREVIEWABLE = new Set(['html', 'svg'])

function loadChats(): Chat[] {
  try { return JSON.parse(localStorage.getItem(STORE) ?? '[]') } catch { return [] }
}
function greeting() {
  const h = new Date().getHours()
  return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}
const readAs = (file: File, kind: 'text' | 'url') => new Promise<string>((resolve, reject) => {
  const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = reject
  if (kind === 'text') r.readAsText(file); else r.readAsDataURL(file)
})

export default function ChatApp({ onNavigate }: { onNavigate: (hash: string) => void }) {
  const [chats, setChats] = useState<Chat[]>(loadChats)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [pending, setPending] = useState<{ name: string; text?: string; image?: string }[]>([])
  const [model, setModel] = useState(() => localStorage.getItem('salmanai.model') ?? 'ultra')
  const [thinking, setThinking] = useState(() => localStorage.getItem('salmanai.thinking') === '1')
  const [webTools, setWebTools] = useState(() => localStorage.getItem('salmanai.web') !== '0')
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 900)
  const [modelMenu, setModelMenu] = useState(false)
  const [search, setSearch] = useState('')
  const [artifact, setArtifact] = useState<ArtifactRef | null>(null)
  const [artifactTab, setArtifactTab] = useState<'preview' | 'code'>('preview')
  const abortRef = useRef<AbortController | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const stickRef = useRef(true)

  const active = chats.find((c) => c.id === activeId) ?? null
  const busy = Boolean(active?.messages.some((m) => m.streaming))

  useEffect(() => {
    const t = setTimeout(() => {
      try { localStorage.setItem(STORE, JSON.stringify(chats.slice(0, 100).map((c) => ({ ...c, messages: c.messages.map((m) => ({ ...m, streaming: false })) })))) }
      catch { /* storage full: keep in memory */ }
    }, 300)
    return () => clearTimeout(t)
  }, [chats])
  useEffect(() => { localStorage.setItem('salmanai.model', model) }, [model])
  useEffect(() => { localStorage.setItem('salmanai.thinking', thinking ? '1' : '0') }, [thinking])
  useEffect(() => { localStorage.setItem('salmanai.web', webTools ? '1' : '0') }, [webTools])
  useEffect(() => {
    const el = scrollRef.current
    if (el && stickRef.current) el.scrollTop = el.scrollHeight
  }, [chats, activeId])
  useEffect(() => {
    const ta = taRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 260)}px`
  }, [input])

  const patchMsg = useCallback((chatId: string, msgId: string, fn: (m: Msg) => Msg) => {
    setChats((prev) => prev.map((c) => c.id !== chatId ? c : { ...c, updated: Date.now(), messages: c.messages.map((m) => m.id === msgId ? fn(m) : m) }))
  }, [])

  const run = useCallback(async (chatId: string, history: Msg[]) => {
    const assistantId = uid()
    setChats((prev) => prev.map((c) => c.id === chatId ? { ...c, messages: [...history, { id: assistantId, role: 'assistant', content: '', streaming: true }] } : c))
    stickRef.current = true
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const res = await fetch('/api/chat', {
        method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, thinking, tools: webTools, messages: history.map((m) => ({ role: m.role, content: m.content, images: m.images })) }),
      })
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}))
        throw new Error(j.error ?? `Server returned HTTP ${res.status}. Is the API running (npm run api)?`)
      }
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      let autoOpened = false
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        const parts = buf.split('\n\n')
        buf = parts.pop() ?? ''
        for (const part of parts) {
          const ev = part.match(/^event: (.*)$/m)?.[1]
          const raw = part.match(/^data: (.*)$/m)?.[1]
          if (!ev || !raw) continue
          const data = JSON.parse(raw)
          if (ev === 'text') {
            patchMsg(chatId, assistantId, (m) => {
              const content = m.content + data.text
              if (!autoOpened) {
                const segs = splitSegments(content).filter((s) => s.kind === 'code')
                const idx = segs.findIndex((s) => s.kind === 'code' && PREVIEWABLE.has(s.lang))
                if (idx >= 0) { autoOpened = true; setTimeout(() => { setArtifact({ msgId: assistantId, index: idx }); setArtifactTab('code') }) }
              }
              return { ...m, content }
            })
          } else if (ev === 'thinking') patchMsg(chatId, assistantId, (m) => ({ ...m, thinking: (m.thinking ?? '') + data.text }))
          else if (ev === 'tool') patchMsg(chatId, assistantId, (m) => {
            const tools = [...(m.tools ?? [])]
            const i = tools.findIndex((t) => t.id === data.id)
            if (i >= 0) tools[i] = data; else tools.push(data)
            return { ...m, tools }
          })
          else if (ev === 'error') patchMsg(chatId, assistantId, (m) => ({ ...m, error: data.error }))
        }
      }
      if (autoOpened) setArtifactTab('preview')
    } catch (error) {
      if (!controller.signal.aborted) patchMsg(chatId, assistantId, (m) => ({ ...m, error: (error as Error).message }))
    } finally {
      patchMsg(chatId, assistantId, (m) => ({ ...m, streaming: false }))
      abortRef.current = null
    }
  }, [model, thinking, webTools, patchMsg])

  const submit = useCallback(async (override?: string) => {
    const text = (override ?? input).trim()
    if ((!text && !pending.length) || busy) return
    const fileText = pending.filter((p) => p.text !== undefined).map((p) => `\n\n<file name="${p.name}">\n${p.text}\n</file>`).join('')
    const msg: Msg = { id: uid(), role: 'user', content: text + fileText, images: pending.filter((p) => p.image).map((p) => p.image!), files: pending.map((p) => p.name) }
    let chatId = activeId
    let history: Msg[]
    if (!active) {
      chatId = uid()
      history = [msg]
      setChats((prev) => [{ id: chatId!, title: (text || pending[0]?.name || 'New chat').slice(0, 48), messages: history, updated: Date.now() }, ...prev])
      setActiveId(chatId)
    } else {
      history = [...active.messages, msg]
    }
    setInput(''); setPending([])
    await run(chatId!, history)
  }, [input, pending, busy, activeId, active, run])

  const retry = useCallback(() => {
    if (!active || busy) return
    const msgs = [...active.messages]
    while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop()
    if (msgs.length) void run(active.id, msgs)
  }, [active, busy, run])

  const addFiles = async (files: FileList | File[]) => {
    const list = await Promise.all(Array.from(files).map(async (f) => {
      if (f.type.startsWith('image/')) {
        if (f.size > 4_000_000) { alert(`${f.name} is over 4 MB`); return null }
        return { name: f.name, image: await readAs(f, 'url') }
      }
      if (f.size > 1_500_000) { alert(`${f.name} is too large to read as text`); return null }
      return { name: f.name, text: (await readAs(f, 'text')).slice(0, 200_000) }
    }))
    setPending((p) => [...p, ...list.filter(Boolean) as typeof p])
  }

  const newChat = () => { abortRef.current?.abort(); setActiveId(null); setArtifact(null); setInput(''); if (window.innerWidth < 900) setSidebarOpen(false); setTimeout(() => taRef.current?.focus()) }
  const deleteChat = (id: string) => { setChats((p) => p.filter((c) => c.id !== id)); if (id === activeId) newChat() }

  const artifactCode = useMemo(() => {
    if (!artifact || !active) return null
    const m = active.messages.find((x) => x.id === artifact.msgId)
    const seg = m ? splitSegments(m.content).filter((s) => s.kind === 'code')[artifact.index] : undefined
    return seg && seg.kind === 'code' ? seg : null
  }, [artifact, active])

  const filtered = chats.filter((c) => c.title.toLowerCase().includes(search.toLowerCase()))
  const currentModel = MODELS.find((m) => m.id === model) ?? MODELS[0]

  const composer = (
    <div className="sa-composer" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void addFiles(e.dataTransfer.files) }}>
      {pending.length > 0 && (
        <div className="sa-pending">
          {pending.map((p, i) => (
            <div key={i} className="sa-file-chip">
              {p.image ? <img src={p.image} alt="" /> : <span className="sa-file-ext">{p.name.split('.').pop()?.slice(0, 4).toUpperCase()}</span>}
              <span>{p.name}</span>
              <button onClick={() => setPending((x) => x.filter((_, j) => j !== i))} aria-label="Remove"><Icon name="x" size={11} /></button>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={taRef} value={input} rows={1} autoFocus
        placeholder={active ? 'Reply to SalmanAI…' : 'How can I help you today?'}
        onChange={(e) => setInput(e.target.value)}
        onPaste={(e) => { const f = Array.from(e.clipboardData.files); if (f.length) { e.preventDefault(); void addFiles(f) } }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit() } }}
      />
      <div className="sa-composer-bar">
        <div className="sa-composer-left">
          <button className="sa-icon-btn" title="Add files or photos" onClick={() => fileRef.current?.click()}><Icon name="plus" size={18} /></button>
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = '' }} />
          <button className={`sa-toggle ${thinking ? 'on' : ''}`} title="Extended thinking" onClick={() => setThinking(!thinking)}><Icon name="sparkles" size={15} /><span>Think</span></button>
          <button className={`sa-toggle ${webTools ? 'on' : ''}`} title="Web search" onClick={() => setWebTools(!webTools)}><Icon name="zoomIn" size={15} /><span>Search</span></button>
        </div>
        <div className="sa-composer-right">
          <div className="sa-model">
            <button className="sa-model-btn" onClick={() => setModelMenu(!modelMenu)}>{currentModel.name}<Icon name="chevronDown" size={13} /></button>
            {modelMenu && (
              <div className="sa-model-menu" onMouseLeave={() => setModelMenu(false)}>
                {MODELS.map((m) => (
                  <button key={m.id} onClick={() => { setModel(m.id); setModelMenu(false) }}>
                    <div><b>{m.name}</b><small>{m.desc}</small></div>{m.id === model && <Icon name="check" size={15} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          {busy
            ? <button className="sa-send stop" title="Stop" onClick={() => abortRef.current?.abort()}><span className="sa-stop-sq" /></button>
            : <button className="sa-send" title="Send" disabled={!input.trim() && !pending.length} onClick={() => void submit()}><Icon name="arrowUp" size={17} /></button>}
        </div>
      </div>
    </div>
  )

  return (
    <div className={`sa-app ${sidebarOpen ? 'sb-open' : 'sb-closed'} ${artifactCode ? 'with-artifact' : ''}`}>
      <aside className="sa-sidebar">
        <div className="sa-sb-top">
          <button className="sa-icon-btn" title="Toggle sidebar" onClick={() => setSidebarOpen(!sidebarOpen)}><Icon name="rows" size={18} /></button>
          <span className="sa-brand"><span className="sa-logo"><Icon name="sparkles" size={15} /></span>SalmanAI</span>
        </div>
        <button className="sa-new" onClick={newChat}><span className="sa-new-plus"><Icon name="plus" size={14} /></span>New chat</button>
        <nav className="sa-nav">
          <button onClick={() => onNavigate('#/studio')}><Icon name="film" size={16} />Video Studio</button>
          <button onClick={() => onNavigate('#/auto-edit')}><Icon name="scissors" size={16} />Auto Edit</button>
          <button onClick={() => onNavigate('#/agent')}><Icon name="zap" size={16} />Agent Workspace</button>
          <button onClick={() => onNavigate('#/learning')}><Icon name="layers" size={16} />Skills &amp; Learning</button>
        </nav>
        <div className="sa-search"><Icon name="zoomIn" size={14} /><input placeholder="Search chats" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <div className="sa-recents-label">Recents</div>
        <div className="sa-recents">
          {filtered.map((c) => (
            <div key={c.id} className={`sa-recent ${c.id === activeId ? 'active' : ''}`} onClick={() => { setActiveId(c.id); setArtifact(null); if (window.innerWidth < 900) setSidebarOpen(false) }}>
              <span>{c.title}</span>
              <button title="Delete" onClick={(e) => { e.stopPropagation(); deleteChat(c.id) }}><Icon name="trash" size={13} /></button>
            </div>
          ))}
          {!filtered.length && <div className="sa-recents-empty">No chats yet</div>}
        </div>
        <div className="sa-user"><span className="sa-avatar">S</span><div><b>Salman</b><small>Nemotron on NVIDIA</small></div></div>
      </aside>
      {sidebarOpen && <div className="sa-scrim" onClick={() => setSidebarOpen(false)} />}

      <main className="sa-main">
        <header className="sa-topbar">
          {!sidebarOpen && <button className="sa-icon-btn" onClick={() => setSidebarOpen(true)}><Icon name="rows" size={18} /></button>}
          {!sidebarOpen && <button className="sa-icon-btn" title="New chat" onClick={newChat}><Icon name="plus" size={18} /></button>}
          <div className="sa-title">{active?.title ?? ''}</div>
        </header>

        {!active ? (
          <div className="sa-home">
            <h1 className="sa-greet"><span className="sa-greet-mark"><Icon name="sparkles" size={30} /></span>{greeting()}, Salman</h1>
            {composer}
            <div className="sa-suggest">
              {SUGGESTIONS.map((s) => <button key={s.label} onClick={() => void submit(s.prompt)}><Icon name={s.icon} size={15} />{s.label}</button>)}
            </div>
          </div>
        ) : (
          <>
            <div className="sa-scroll" ref={scrollRef} onScroll={(e) => { const el = e.currentTarget; stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}>
              <div className="sa-thread">
                {active.messages.map((m, i) => m.role === 'user'
                  ? <UserBubble key={m.id} m={m} />
                  : <AssistantMsg key={m.id} m={m} last={i === active.messages.length - 1} onRetry={retry}
                      onOpen={(index) => { setArtifact({ msgId: m.id, index }); setArtifactTab('preview') }} />)}
              </div>
            </div>
            <div className="sa-dock">{composer}<p className="sa-disclaimer">SalmanAI can make mistakes. Please double-check responses.</p></div>
          </>
        )}
      </main>

      {artifactCode && (
        <section className="sa-artifact">
          <header>
            <div className="sa-art-tabs">
              <button className={artifactTab === 'preview' ? 'on' : ''} onClick={() => setArtifactTab('preview')}><Icon name="eye" size={14} />Preview</button>
              <button className={artifactTab === 'code' ? 'on' : ''} onClick={() => setArtifactTab('code')}>{'</>'} Code</button>
            </div>
            <div className="sa-art-actions">
              <CopyBtn text={artifactCode.code} />
              <button className="sa-icon-btn" title="Download" onClick={() => {
                const blob = new Blob([artifactCode.code], { type: artifactCode.lang === 'svg' ? 'image/svg+xml' : 'text/html' })
                const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `salmanai.${artifactCode.lang}`; a.click()
              }}><Icon name="download" size={15} /></button>
              <button className="sa-icon-btn" title="Close" onClick={() => setArtifact(null)}><Icon name="x" size={16} /></button>
            </div>
          </header>
          {artifactTab === 'preview'
            ? <iframe title="Preview" sandbox="allow-scripts allow-forms allow-modals allow-popups" srcDoc={artifactCode.lang === 'svg' ? `<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">${artifactCode.code}</body>` : artifactCode.code} />
            : <pre className="sa-art-code"><code>{artifactCode.code}</code></pre>}
        </section>
      )}
    </div>
  )
}

function CopyBtn({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button className="sa-icon-btn" title="Copy" onClick={() => { void navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1400) }}>
      <Icon name={done ? 'check' : 'copy'} size={14} />{label && <span>{done ? 'Copied' : label}</span>}
    </button>
  )
}

function UserBubble({ m }: { m: Msg }) {
  const shown = m.content.replace(/\n\n<file name="[^"]*">[\s\S]*?<\/file>/g, '')
  return (
    <div className="sa-user-row">
      {(m.images?.length || m.files?.length) ? (
        <div className="sa-user-files">
          {m.images?.map((src, i) => <img key={i} src={src} alt="" />)}
          {m.files?.filter((f) => !/\.(png|jpe?g|gif|webp|bmp)$/i.test(f)).map((f) => <span key={f} className="sa-file-chip"><span className="sa-file-ext">{f.split('.').pop()?.slice(0, 4).toUpperCase()}</span><span>{f}</span></span>)}
        </div>
      ) : null}
      {shown && <div className="sa-user-bubble">{shown}</div>}
    </div>
  )
}

function AssistantMsg({ m, last, onRetry, onOpen }: { m: Msg; last: boolean; onRetry: () => void; onOpen: (index: number) => void }) {
  const [showThink, setShowThink] = useState(false)
  const segments = splitSegments(m.content)
  let codeIndex = -1
  const waiting = m.streaming && !m.content && !m.thinking && !m.tools?.length
  return (
    <div className="sa-asst">
      <div className="sa-asst-mark"><Icon name="sparkles" size={16} /></div>
      <div className="sa-asst-body">
        {m.thinking && (
          <div className="sa-think">
            <button onClick={() => setShowThink(!showThink)}>
              <Icon name={showThink ? 'chevronDown' : 'chevronRight'} size={13} />{m.streaming && !m.content ? 'Thinking…' : 'Thought process'}
            </button>
            {showThink && <div className="sa-think-text">{m.thinking}</div>}
          </div>
        )}
        {m.tools?.map((t) => (
          <div key={t.id} className="sa-tool">
            {t.status === 'running' ? <Icon name="loader" size={13} spin /> : <Icon name={t.name === 'web_search' ? 'zoomIn' : 'eye'} size={13} />}
            <span>{t.name === 'web_search' ? `Searched the web: ${String(t.input.query ?? '')}` : `Read ${String(t.input.url ?? '')}`}</span>
            {t.sources && t.sources.length > 0 && (
              <div className="sa-sources">{t.sources.slice(0, 6).map((s) => <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" title={s.url}>{hostOf(s.url)}</a>)}</div>
            )}
          </div>
        ))}
        {waiting && <div className="sa-dots"><i /><i /><i /></div>}
        <div className="sa-md">
          {segments.map((s, i) => {
            if (s.kind === 'md') return <div key={i} dangerouslySetInnerHTML={{ __html: markdownToHtml(s.text) }} />
            codeIndex++
            const idx = codeIndex
            if (PREVIEWABLE.has(s.lang)) {
              return (
                <button key={i} className="sa-art-card" onClick={() => onOpen(idx)}>
                  <span className="sa-art-icon">{s.closed ? '</>' : <Icon name="loader" size={16} spin />}</span>
                  <span><b>{titleOf(s.code, s.lang)}</b><small>{s.closed ? `Click to open ${s.lang.toUpperCase()} preview` : 'Writing…'}</small></span>
                </button>
              )
            }
            return (
              <div key={i} className="sa-code">
                <div className="sa-code-head"><span>{s.lang || 'code'}</span><CopyBtn text={s.code} label="Copy" /></div>
                <pre><code>{s.code}</code></pre>
              </div>
            )
          })}
          {m.streaming && m.content && <span className="sa-caret" />}
        </div>
        {m.error && <div className="sa-error"><Icon name="alert" size={14} />{m.error}</div>}
        {!m.streaming && (m.content || m.error) && (
          <div className="sa-actions">
            <CopyBtn text={m.content} />
            {last && <button className="sa-icon-btn" title="Retry" onClick={onRetry}><Icon name="repeat" size={14} /></button>}
          </div>
        )}
      </div>
    </div>
  )
}

function hostOf(url: string) { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url } }
function titleOf(code: string, lang: string) {
  const t = code.match(/<title[^>]*>([^<]{1,60})/i)?.[1]?.trim()
  return t || (lang === 'svg' ? 'SVG graphic' : 'Web page')
}
