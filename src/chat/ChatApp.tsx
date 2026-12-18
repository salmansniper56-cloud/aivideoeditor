import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { markdownToHtml, splitSegments } from './markdown'
import { downloadFile, downloadZip, fileNameOf, kindOf, KIND_LABEL, parseSheets, parseSlides, type FileKind } from './files'
import './chat.css'

type ToolEvent = { id: string; name: string; input: Record<string, unknown>; status: 'running' | 'done'; summary?: string; sources?: { title: string; url: string }[]; output?: string; code?: number }
type WsFile = { path: string; bytes: number }
type Skill = { id: string; name: string; text: string; on: boolean }
type Approval = { id: string; name: string; input: Record<string, unknown>; state: 'pending' | 'allowed' | 'denied' }
type DesktopBridge = { changeFolder?: () => Promise<void>; openFolder?: () => void; openSettings?: () => void }
type Msg = { approvals?: Approval[]; id: string; role: 'user' | 'assistant'; content: string; images?: string[]; files?: string[]; thinking?: string; tools?: ToolEvent[]; error?: string; streaming?: boolean; notice?: string; wsFiles?: { workspace: string; files: WsFile[] } }
type Chat = { id: string; title: string; messages: Msg[]; updated: number; pinned?: boolean }
type ArtifactRef = { msgId: string; index: number }

const STORE = 'salmanai.chats.v1'
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
const MODELS = [
  { id: 'fast', name: 'Nemotron Lightning', desc: 'Fast, for everyday tasks' },
  { id: 'ultra', name: 'Nemotron Ultra', desc: 'Most capable, can be slow when busy' },
]
const SUGGESTIONS = [
  { icon: 'sparkles', label: 'Write', prompt: 'Write a catchy Instagram caption for a new car launch reel' },
  { icon: 'layers', label: 'Code', prompt: 'Build a modern landing page for a coffee shop as one HTML file' },
  { icon: 'zoomIn', label: 'Research', prompt: 'Search the web: what are the latest AI video generation models this month?' },
  { icon: 'film', label: 'Video ideas', prompt: 'Give me 5 viral Reel ideas for a Suzuki dealership' },
] as const
const PREVIEWABLE = new Set(['html', 'svg'])
const isPreviewable = (lang: string) => PREVIEWABLE.has(lang) || fileNameOf(lang) !== null
const STYLES = [
  { id: 'normal', name: 'Normal', desc: 'Default responses' },
  { id: 'concise', name: 'Concise', desc: 'Shorter, more direct' },
  { id: 'explanatory', name: 'Explanatory', desc: 'Teaches step by step' },
  { id: 'formal', name: 'Formal', desc: 'Clear and professional' },
]
const ls = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d } catch { return d } }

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
  const [model, setModel] = useState(() => localStorage.getItem('salmanai.model.v2') ?? 'fast')
  const [thinking, setThinking] = useState(() => localStorage.getItem('salmanai.thinking') === '1')
  const [webTools, setWebTools] = useState(() => localStorage.getItem('salmanai.web') !== '0')
  const [agentMode, setAgentMode] = useState(() => ls('salmanai.agent', '0') === '1')
  const [agentReady, setAgentReady] = useState<boolean | null>(null)
  const [local, setLocal] = useState<{ folder: string; shell: string; platform: string } | null>(null)
  const [autoApprove, setAutoApprove] = useState(() => ls('salmanai.autoApprove', '0') === '1')
  const desktop = (window as unknown as { salmanDesktop?: DesktopBridge }).salmanDesktop
  const [builtin, setBuiltin] = useState<{ name: string; description: string }[]>([])
  const [style, setStyle] = useState(() => ls('salmanai.style', 'normal'))
  const [theme, setTheme] = useState(() => ls('salmanai.theme', 'dark'))
  const [skills, setSkills] = useState<Skill[]>(() => { try { return JSON.parse(ls('salmanai.skills', '[]')) } catch { return [] } })
  const [plusMenu, setPlusMenu] = useState(false)
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [userMenu, setUserMenu] = useState(false)
  const [chatMenu, setChatMenu] = useState(false)
  const [infoOpen, setInfoOpen] = useState(() => window.innerWidth > 1280)
  const [searchOpen, setSearchOpen] = useState(false)
  const [showPinned, setShowPinned] = useState(true)
  const [showRecents, setShowRecents] = useState(true)
  const [copiedChat, setCopiedChat] = useState(false)
  const [listening, setListening] = useState(false)
  const recRef = useRef<{ stop: () => void } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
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
  useEffect(() => { localStorage.setItem('salmanai.model.v2', model) }, [model])
  useEffect(() => { localStorage.setItem('salmanai.thinking', thinking ? '1' : '0') }, [thinking])
  useEffect(() => { localStorage.setItem('salmanai.web', webTools ? '1' : '0') }, [webTools])
  useEffect(() => { localStorage.setItem('salmanai.agent', agentMode ? '1' : '0') }, [agentMode])
  useEffect(() => {
    localStorage.setItem('salmanai.autoApprove', autoApprove ? '1' : '0')
    // Desktop: tell the local server right away, so it also applies to the task that is running now.
    if (local) void fetch('/api/chat-mode', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ autonomous: autoApprove }) }).catch(() => {})
  }, [autoApprove, local])
  const [modeMenu, setModeMenu] = useState(false)
  useEffect(() => { const on = () => setAutoApprove(true); window.addEventListener('salmanai-autoapprove', on); return () => window.removeEventListener('salmanai-autoapprove', on) }, [])
  // Close any open popover on outside click or Escape, like Claude's menus.
  useEffect(() => {
    const closeAll = () => { setPlusMenu(false); setModelMenu(false); setUserMenu(false); setChatMenu(false); setModeMenu(false) }
    const onDown = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.sa-pop-wrap, .sa-model')) closeAll() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeAll() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [])
  useEffect(() => { localStorage.setItem('salmanai.style', style) }, [style])
  useEffect(() => { localStorage.setItem('salmanai.theme', theme) }, [theme])
  useEffect(() => { try { localStorage.setItem('salmanai.skills', JSON.stringify(skills)) } catch { /* full */ } }, [skills])
  useEffect(() => { fetch('/api/chat-config').then((r) => r.ok ? r.json() : { agent: false }).then((j) => { setAgentReady(Boolean(j.agent)); if (j.local) { setLocal(j.local); setAgentMode(true) }; setBuiltin(Array.isArray(j.skills) ? j.skills : []) }).catch(() => setAgentReady(false)) }, [])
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
      let answer = ''          // everything streamed so far for this answer
      let autoOpened = false
      let gotAnything = false
      // A hosting time limit (e.g. Vercel's 5 minutes) can cut a long answer off. When the stream ends
      // without the server's "done" event, ask again and continue the same message from where it stopped.
      for (let attempt = 0; attempt < 40; attempt++) {
        const res = await fetch('/api/chat', {
          method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model, thinking, tools: webTools, agent: agentMode, autoApprove, workspace: chatId, style, skills: skills.filter((k) => k.on).map((k) => ({ name: k.name, text: k.text })), partial: attempt > 0 ? answer : undefined, messages: history.map((m) => ({ role: m.role, content: m.content, images: m.images })) }),
        })
        if (!res.ok || !res.body) {
          const j = await res.json().catch(() => ({}))
          throw new Error(j.error ?? `Server returned HTTP ${res.status}. Is the API running (npm run api)?`)
        }
        const reader = res.body.getReader()
        const dec = new TextDecoder()
        let buf = ''
        let finished = false
        let failed = false
        try {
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
              if (ev === 'text' || ev === 'error' || ev === 'files') gotAnything = true
              if (ev === 'done') finished = true
              if (ev === 'text') {
                answer += data.text
                patchMsg(chatId, assistantId, (m) => {
                  const content = m.content + data.text
                  if (!autoOpened) {
                    const segs = splitSegments(content).filter((s) => s.kind === 'code')
                    const idx = segs.findIndex((s) => s.kind === 'code' && isPreviewable(s.lang))
                    if (idx >= 0) { autoOpened = true; setTimeout(() => { setArtifact({ msgId: assistantId, index: idx }); setArtifactTab('code') }) }
                  }
                  return { ...m, content, notice: m.notice === 'Continuing…' ? undefined : m.notice }
                })
              } else if (ev === 'thinking') patchMsg(chatId, assistantId, (m) => ({ ...m, thinking: (m.thinking ?? '') + data.text }))
              else if (ev === 'tool') patchMsg(chatId, assistantId, (m) => {
                const tools = [...(m.tools ?? [])]
                const i = tools.findIndex((t) => t.id === data.id)
                if (i >= 0) tools[i] = data; else tools.push(data)
                return { ...m, tools }
              })
              else if (ev === 'notice') patchMsg(chatId, assistantId, (m) => ({ ...m, notice: data.text }))
              else if (ev === 'files') patchMsg(chatId, assistantId, (m) => ({ ...m, wsFiles: data }))
              else if (ev === 'approval') patchMsg(chatId, assistantId, (m) => ({ ...m, approvals: [...(m.approvals ?? []), { ...data, state: 'pending' }] }))
              else if (ev === 'approval_done') patchMsg(chatId, assistantId, (m) => ({ ...m, approvals: (m.approvals ?? []).map((a) => a.id === data.id ? { ...a, state: data.allowed ? 'allowed' : 'denied' } : a) }))
              else if (ev === 'error') { failed = true; patchMsg(chatId, assistantId, (m) => ({ ...m, error: data.error })) }
            }
          }
        } catch (streamError) {
          if (controller.signal.aborted) throw streamError
          // network drop mid-answer: fall through and continue
        }
        if (finished || failed || controller.signal.aborted) break
        if (!answer.trim()) break // nothing to continue from
        patchMsg(chatId, assistantId, (m) => ({ ...m, notice: 'Continuing…' }))
      }
      if (autoOpened) setArtifactTab('preview')
      if (!gotAnything) patchMsg(chatId, assistantId, (m) => m.error ? m : ({ ...m, error: 'No reply came back from the server. Press Retry, or switch to Nemotron Lightning.' }))
    } catch (error) {
      if (!controller.signal.aborted) patchMsg(chatId, assistantId, (m) => ({ ...m, error: (error as Error).message }))
    } finally {
      patchMsg(chatId, assistantId, (m) => ({ ...m, streaming: false }))
      abortRef.current = null
    }
  }, [model, thinking, webTools, agentMode, autoApprove, style, skills, patchMsg])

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
    setInput(''); setPending([]); setPlusMenu(false); setModelMenu(false)
    await run(chatId!, history)
  }, [input, pending, busy, activeId, active, run])

  const retry = useCallback(() => {
    if (!active || busy) return
    const msgs = [...active.messages]
    while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop()
    if (msgs.length) void run(active.id, msgs)
  }, [active, busy, run])

  const editAndResend = useCallback((msgId: string, text: string) => {
    if (!active || busy) return
    const i = active.messages.findIndex((m) => m.id === msgId)
    if (i < 0) return
    const old = active.messages[i]
    const files = old.content.match(/\n\n<file name="[^"]*">[\s\S]*?<\/file>/g)?.join('') ?? ''
    void run(active.id, [...active.messages.slice(0, i), { ...old, id: uid(), content: text + files }])
  }, [active, busy, run])

  const importSkills = async (files: FileList) => {
    const added: Skill[] = []
    for (const f of Array.from(files)) {
      const text = (await readAs(f, 'text')).slice(0, 20_000)
      const name = text.match(/^name:\s*(.+)$/m)?.[1]?.trim() || f.name.replace(/\.(md|txt)$/i, '').replace(/^SKILL$/i, 'skill')
      added.push({ id: uid(), name, text, on: true })
    }
    setSkills((s) => [...added, ...s])
  }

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

  const toggleVoice = () => {
    type SR = { lang: string; interimResults: boolean; continuous: boolean; start: () => void; stop: () => void; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void }
    const W = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR }
    const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition
    if (!Ctor) { alert('Voice input works in Chrome or Edge.'); return }
    if (listening) { recRef.current?.stop(); return }
    const rec = new Ctor()
    rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = true
    const base = input ? input.trimEnd() + ' ' : ''
    rec.onresult = (e) => setInput(base + Array.from(e.results).map((r) => r[0].transcript).join(''))
    rec.onend = () => setListening(false)
    recRef.current = rec; rec.start(); setListening(true)
  }

  const usedTools = new Set((active?.messages ?? []).flatMap((m) => (m.tools ?? []).map((t) => t.name)))
  const uploads = (active?.messages ?? []).reduce((n, m) => n + (m.files?.length ?? 0), 0)
  const pinned = filtered.filter((c) => c.pinned)
  const recents = filtered.filter((c) => !c.pinned)
  const recentRow = (c: Chat) => (
    <div key={c.id} className={`sa-recent ${c.id === activeId ? 'active' : ''}`} onClick={() => { setActiveId(c.id); setArtifact(null); if (window.innerWidth < 900) setSidebarOpen(false) }}>
      <span>{c.title}</span>
      <button title={c.pinned ? 'Unpin' : 'Pin'} onClick={(e) => { e.stopPropagation(); setChats((p) => p.map((x) => x.id === c.id ? { ...x, pinned: !x.pinned } : x)) }}><Icon name={c.pinned ? 'x' : 'pointer'} size={13} /></button>
      <button title="Delete" onClick={(e) => { e.stopPropagation(); deleteChat(c.id) }}><Icon name="trash" size={13} /></button>
    </div>
  )

  const composer = (
    <div className="sa-composer-wrap">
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
        <div className="sa-composer-row">
          <div className="sa-pop-wrap">
            <button className="sa-icon-btn round" title="Add files, tools, styles and skills" onClick={() => setPlusMenu(!plusMenu)}><Icon name="plus" size={18} /></button>
            {plusMenu && (
              <div className="sa-pop up" onMouseLeave={() => setPlusMenu(false)}>
                <button onClick={() => { setPlusMenu(false); fileRef.current?.click() }}><Icon name="upload" size={15} />Add files or photos</button>
                <div className="sa-pop-label">Tools</div>
                <button onClick={() => setWebTools(!webTools)}><Icon name="zoomIn" size={15} />Web search<i className={`sa-switch sm ${webTools ? 'on' : ''}`}><i /></i></button>
                <button onClick={() => setThinking(!thinking)}><Icon name="sparkles" size={15} />Extended thinking<i className={`sa-switch sm ${thinking ? 'on' : ''}`}><i /></i></button>
                <button onClick={() => setAgentMode(!agentMode)} title={agentReady === false ? 'Agent runner not connected yet' : ''}><Icon name="zap" size={15} />Agent mode<i className={`sa-switch sm ${agentMode ? 'on' : ''}`}><i /></i></button>
                {local && <button onClick={() => setAutoApprove(!autoApprove)}><Icon name="shield" size={15} />Ask before running<i className={`sa-switch sm ${!autoApprove ? 'on' : ''}`}><i /></i></button>}
                {local && desktop?.changeFolder && <button onClick={() => { setPlusMenu(false); void desktop.changeFolder?.() }}><Icon name="folder" size={15} />Change folder <small>{local.folder.split(/[\\/]/).pop()}</small></button>}
                <button onClick={() => { setPlusMenu(false); setSkillsOpen(true) }}><Icon name="layers" size={15} />Skills <small>{builtin.length + skills.filter((k) => k.on).length}</small></button>
                <div className="sa-pop-label">Style</div>
                {STYLES.map((st) => <button key={st.id} onClick={() => { setStyle(st.id); setPlusMenu(false) }}><span className="sa-pop-text"><b>{st.name}</b><small>{st.desc}</small></span>{style === st.id && <Icon name="check" size={14} />}</button>)}
              </div>
            )}
          </div>
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = '' }} />
          <textarea
            ref={taRef} value={input} rows={1} autoFocus
            placeholder={active ? 'Reply' : 'How can I help you today?'}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => { const f = Array.from(e.clipboardData.files); if (f.length) { e.preventDefault(); void addFiles(f) } }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit() } }}
          />
          <button className={`sa-icon-btn ${listening ? 'rec' : ''}`} title="Voice input" onClick={toggleVoice}><Icon name="mic" size={17} /></button>
          {busy
            ? <button className="sa-send stop" title="Stop" onClick={() => abortRef.current?.abort()}><span className="sa-stop-sq" /></button>
            : (input.trim() || pending.length)
              ? <button className="sa-send" title="Send" onClick={() => void submit()}><Icon name="arrowUp" size={17} /></button>
              : <button className="sa-icon-btn" title="Voice input" onClick={toggleVoice}><Icon name="audioLines" size={17} /></button>}
        </div>
        {(webTools || thinking || agentMode || style !== 'normal') && (
          <div className="sa-chips">
            {webTools && <span onClick={() => setWebTools(false)}><Icon name="zoomIn" size={12} />Search ×</span>}
            {thinking && <span onClick={() => setThinking(false)}><Icon name="sparkles" size={12} />Thinking ×</span>}
            {agentMode && <span onClick={() => setAgentMode(false)}><Icon name="zap" size={12} />Agent ×</span>}
            {style !== 'normal' && <span onClick={() => setStyle('normal')}>{STYLES.find((x) => x.id === style)?.name} ×</span>}
          </div>
        )}
      </div>
      <div className="sa-under">
        <span className="sa-disclaimer">SalmanAI is AI and can make mistakes.</span>
        <div className="sa-pop-wrap">
          <button className="sa-model-btn" onClick={() => setModelMenu(!modelMenu)}><b>{currentModel.name.replace('Nemotron ', '')}</b>{thinking ? ' Extended' : ' Standard'}<Icon name="chevronDown" size={12} /></button>
          {modelMenu && (
            <div className="sa-model-menu" onMouseLeave={() => setModelMenu(false)}>
              {MODELS.map((m) => (
                <button key={m.id} onClick={() => { setModel(m.id); setModelMenu(false) }}>
                  <div><b>{m.name}</b><small>{m.desc}</small></div>{m.id === model && <Icon name="check" size={15} />}
                </button>
              ))}
              <div className="sa-pop-label">Effort</div>
              <button onClick={() => { setThinking(false); setModelMenu(false) }}><div><b>Standard</b><small>Answers right away</small></div>{!thinking && <Icon name="check" size={15} />}</button>
              <button onClick={() => { setThinking(true); setModelMenu(false) }}><div><b>Extended</b><small>Thinks before answering</small></div>{thinking && <Icon name="check" size={15} />}</button>
            </div>
          )}
        </div>
        {local ? (
          <div className="sa-pop-wrap">
            <button className={`sa-mode-btn ${autoApprove ? 'auto' : ''}`} onClick={() => setModeMenu(!modeMenu)} title="How SalmanAI acts on your PC">
              <Icon name={autoApprove ? 'zap' : 'shield'} size={13} />{autoApprove ? 'Autonomous' : 'Ask first'}<Icon name="chevronDown" size={12} />
            </button>
            {modeMenu && (
              <div className="sa-model-menu sa-mode-menu" onMouseLeave={() => setModeMenu(false)}>
                <button onClick={() => { setAutoApprove(false); setModeMenu(false) }}><div><b>Ask first</b><small>Asks before every command or file overwrite</small></div>{!autoApprove && <Icon name="check" size={15} />}</button>
                <button onClick={() => { setAutoApprove(true); setAgentMode(true); setModeMenu(false) }}><div><b>Autonomous</b><small>Works on its own in your folder, no prompts</small></div>{autoApprove && <Icon name="check" size={15} />}</button>
              </div>
            )}
          </div>
        ) : <span className="sa-auto">{agentMode ? 'Agent' : 'Auto'}</span>}
      </div>
    </div>
  )

  return (
    <div data-theme={theme} className={`sa-app ${sidebarOpen ? 'sb-open' : 'sb-closed'} ${artifactCode ? 'with-artifact' : ''}`}>
      <aside className="sa-sidebar">
        <div className="sa-sb-top">
          <button className="sa-icon-btn" title="Home" onClick={() => onNavigate('#/home')}><Icon name="rows" size={17} /></button>
          <button className="sa-icon-btn" title="Close sidebar" onClick={() => setSidebarOpen(false)}><Icon name="layers" size={17} /></button>
          <button className="sa-icon-btn" title="Back" onClick={() => history.back()}><Icon name="chevronLeft" size={17} /></button>
          <button className="sa-icon-btn" title="Forward" onClick={() => history.forward()}><Icon name="chevronRight" size={17} /></button>
        </div>
        <nav className="sa-nav">
          <button onClick={newChat}><Icon name="plus" size={17} />New</button>
          <button onClick={() => { setSearchOpen(true); setTimeout(() => searchRef.current?.focus()) }}><Icon name="zoomIn" size={17} />Search</button>
          <button onClick={() => onNavigate('#/studio')}><Icon name="folder" size={17} />Projects</button>
          <button onClick={() => onNavigate('#/learning')}><Icon name="rows" size={17} />Your library</button>
          <button onClick={() => onNavigate('#/auto-edit')}><Icon name="scissors" size={17} />Auto Edit</button>
          <button onClick={() => onNavigate('#/agent')}><Icon name="zap" size={17} />Agent<span className="sa-beta">Beta</span></button>
          <button onClick={() => setSkillsOpen(true)}><Icon name="layers" size={17} />Skills</button>
        </nav>
        {searchOpen && <div className="sa-search"><Icon name="zoomIn" size={14} /><input ref={searchRef} placeholder="Search chats" value={search} onChange={(e) => setSearch(e.target.value)} onBlur={() => { if (!search) setSearchOpen(false) }} /></div>}
        <div className="sa-recents">
          {pinned.length > 0 && <>
            <button className="sa-sec" onClick={() => setShowPinned(!showPinned)}>Pinned <Icon name={showPinned ? 'chevronDown' : 'chevronRight'} size={12} /></button>
            {showPinned && pinned.map(recentRow)}
          </>}
          <button className="sa-sec" onClick={() => setShowRecents(!showRecents)}>Recents <Icon name={showRecents ? 'chevronDown' : 'chevronRight'} size={12} /></button>
          {showRecents && recents.map(recentRow)}
          {!filtered.length && <div className="sa-recents-empty">{search ? 'No matching chats' : 'No chats yet'}</div>}
        </div>
        <div className="sa-pop-wrap">
          {userMenu && (
            <div className="sa-pop user" onMouseLeave={() => setUserMenu(false)}>
              <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><Icon name={theme === 'dark' ? 'eye' : 'eyeOff'} size={15} />{theme === 'dark' ? 'Light mode' : 'Dark mode'}</button>
              <button onClick={() => { setUserMenu(false); setSkillsOpen(true) }}><Icon name="layers" size={15} />Skills</button>
              <button onClick={() => onNavigate('#/home')}><Icon name="sparkles" size={15} />About SalmanAI</button>
              <button onClick={() => { if (confirm('Delete all chats?')) { setChats([]); newChat() } }}><Icon name="trash" size={15} />Delete all chats</button>
            </div>
          )}
          <div className="sa-user-bar">
            <button className="sa-user" onClick={() => setUserMenu(!userMenu)}><span className="sa-avatar">S</span><div><b>salman <span className="sa-plan">· Pro</span></b></div><Icon name="chevronDown" size={13} /></button>
            <button className="sa-icon-btn" title={theme === 'dark' ? 'Light mode' : 'Dark mode'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><Icon name={theme === 'dark' ? 'eye' : 'eyeOff'} size={15} /></button>
          </div>
        </div>
      </aside>
      {sidebarOpen && <div className="sa-scrim" onClick={() => setSidebarOpen(false)} />}

      <main className="sa-main">
        <header className="sa-topbar">
          {!sidebarOpen && <button className="sa-icon-btn" title="Open sidebar" onClick={() => setSidebarOpen(true)}><Icon name="layers" size={17} /></button>}
          {!sidebarOpen && <button className="sa-icon-btn" title="New chat" onClick={newChat}><Icon name="plus" size={17} /></button>}
          {active && (
            <div className="sa-crumb sa-pop-wrap">
              <span className="sa-crumb-root" onClick={newChat}>SalmanAI</span><span className="sa-crumb-sep">/</span>
              <span className="sa-crumb-title">{active.title}</span>
              <button className="sa-icon-btn" onClick={() => setChatMenu(!chatMenu)}><Icon name="rows" size={14} /></button>
              {chatMenu && (
                <div className="sa-pop down" onMouseLeave={() => setChatMenu(false)}>
                  <button onClick={() => { setChats((p) => p.map((x) => x.id === active.id ? { ...x, pinned: !x.pinned } : x)); setChatMenu(false) }}><Icon name="pointer" size={15} />{active.pinned ? 'Unpin' : 'Pin'}</button>
                  <button onClick={() => { const t = prompt('Rename chat', active.title); if (t?.trim()) setChats((p) => p.map((x) => x.id === active.id ? { ...x, title: t.trim().slice(0, 80) } : x)); setChatMenu(false) }}><Icon name="type" size={15} />Rename</button>
                  <button onClick={() => { setChatMenu(false); deleteChat(active.id) }}><Icon name="trash" size={15} />Delete</button>
                </div>
              )}
            </div>
          )}
          <div className="sa-top-spacer" />
          {active && <button className="sa-share" onClick={() => { void navigator.clipboard.writeText(active.messages.map((m) => `${m.role === 'user' ? 'You' : 'SalmanAI'}: ${m.content}`).join('\n\n')); setCopiedChat(true); setTimeout(() => setCopiedChat(false), 1500) }}><Icon name={copiedChat ? 'check' : 'share'} size={14} />{copiedChat ? 'Copied' : 'Share'}</button>}
          {active && <button className={`sa-icon-btn ${infoOpen ? 'on' : ''}`} title="Session details" onClick={() => setInfoOpen(!infoOpen)}><Icon name="maximize" size={16} /></button>}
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
          <div className="sa-body">
            <div className="sa-col">
              <div className="sa-scroll" ref={scrollRef} onScroll={(e) => { const el = e.currentTarget; stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}>
                <div className="sa-thread">
                  {active.messages.map((m, i) => m.role === 'user'
                    ? <UserBubble key={m.id} m={m} canEdit={!busy} onEdit={(t) => editAndResend(m.id, t)} />
                    : <AssistantMsg key={m.id} m={m} last={i === active.messages.length - 1} onRetry={retry}
                        onOpen={(index) => { setArtifact({ msgId: m.id, index }); setArtifactTab('preview') }} />)}
                </div>
              </div>
              <div className="sa-dock">{composer}</div>
            </div>
            {infoOpen && !artifactCode && (
              <aside className="sa-info">
                <div className="sa-info-card">
                  <div className="sa-info-h">Model</div>
                  <div className="sa-info-row"><Icon name="sparkles" size={15} />{currentModel.name}<small>{thinking ? 'Extended' : 'Standard'}</small></div>
                  {local && <div className="sa-info-row"><Icon name="folder" size={15} />Folder<small title={local.folder}>{local.folder}</small></div>}
                  <div className="sa-info-row"><Icon name="zap" size={15} />Agent mode<small>{agentMode ? (agentReady ? 'On' : 'Not connected') : 'Off'}</small></div>
                  <div className="sa-info-sep" />
                  <div className="sa-info-h">Used in this session</div>
                  <div className="sa-info-row"><Icon name="upload" size={15} />Uploads<small>{uploads}</small></div>
                  <div className="sa-info-row"><Icon name="zoomIn" size={15} />Web search<small>{usedTools.has('web_search') || usedTools.has('read_url') ? 'Used' : webTools ? 'On' : 'Off'}</small></div>
                  <div className="sa-info-row"><Icon name="layers" size={15} />Skills<small>{skills.filter((k) => k.on).map((k) => k.name).join(', ') || 'None'}</small></div>
                  <div className="sa-info-row"><Icon name="folder" size={15} />Workspace<small>{usedTools.has('bash') || usedTools.has('write_file') ? 'Files created' : '—'}</small></div>
                </div>
              </aside>
            )}
          </div>
        )}
      </main>

      {artifactCode && <ArtifactPanel code={artifactCode.code} lang={artifactCode.lang} closed={artifactCode.closed} tab={artifactTab} setTab={setArtifactTab} onClose={() => setArtifact(null)} />}
      {skillsOpen && (
        <div className="sa-modal-bg" onClick={() => setSkillsOpen(false)}>
          <div className="sa-modal" onClick={(e) => e.stopPropagation()}>
            <header><h3>Skills</h3><button className="sa-icon-btn" onClick={() => setSkillsOpen(false)}><Icon name="x" size={16} /></button></header>
            <p className="sa-modal-sub">Skills are instruction files (like <code>SKILL.md</code>) that teach SalmanAI how to do a task your way. Turned-on skills are used in every chat.</p>
            <label className="sa-skill-upload"><Icon name="cloudUpload" size={18} />Upload .md skill files<input type="file" accept=".md,.txt,text/markdown,text/plain" multiple hidden onChange={(e) => { if (e.target.files) void importSkills(e.target.files); e.target.value = '' }} /></label>
            <div className="sa-skill-list">
              <div className="sa-pop-label">Built-in ({builtin.length})</div>
              {builtin.map((k) => (
                <div key={k.name} className="sa-skill builtin">
                  <div><b>{k.name}</b><small title={k.description}>{k.description}</small></div>
                  <span className="sa-skill-tag">Auto</span>
                </div>
              ))}
              <div className="sa-pop-label">Your skills ({skills.length})</div>
              {skills.map((k) => (
                <div key={k.id} className="sa-skill">
                  <div><b>{k.name}</b><small>{k.text.replace(/^---[\s\S]*?---/, '').trim().slice(0, 110)}</small></div>
                  <button className={`sa-switch ${k.on ? 'on' : ''}`} onClick={() => setSkills((s) => s.map((x) => x.id === k.id ? { ...x, on: !x.on } : x))} aria-label="Toggle"><i /></button>
                  <button className="sa-icon-btn" title="Delete" onClick={() => setSkills((s) => s.filter((x) => x.id !== k.id))}><Icon name="trash" size={14} /></button>
                </div>
              ))}
              {!skills.length && <div className="sa-recents-empty">No skills yet. Upload one to get started.</div>}
            </div>
          </div>
        </div>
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

function UserBubble({ m, canEdit, onEdit }: { m: Msg; canEdit: boolean; onEdit: (text: string) => void }) {
  const shown = m.content.replace(/\n\n<file name="[^"]*">[\s\S]*?<\/file>/g, '')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(shown)
  if (editing) return (
    <div className="sa-user-row">
      <div className="sa-edit">
        <textarea value={draft} autoFocus onChange={(e) => setDraft(e.target.value)} rows={Math.min(10, draft.split('\n').length + 1)} />
        <div><button className="sa-btn-ghost" onClick={() => setEditing(false)}>Cancel</button><button className="sa-btn" disabled={!draft.trim()} onClick={() => { setEditing(false); onEdit(draft.trim()) }}>Save &amp; send</button></div>
      </div>
    </div>
  )
  return (
    <div className="sa-user-row">
      {(m.images?.length || m.files?.length) ? (
        <div className="sa-user-files">
          {m.images?.map((src, i) => <img key={i} src={src} alt="" />)}
          {m.files?.filter((f) => !/\.(png|jpe?g|gif|webp|bmp)$/i.test(f)).map((f) => <span key={f} className="sa-file-chip"><span className="sa-file-ext">{f.split('.').pop()?.slice(0, 4).toUpperCase()}</span><span>{f}</span></span>)}
        </div>
      ) : null}
      {shown && <div className="sa-user-bubble">{shown}</div>}
      <div className="sa-user-actions">
        <CopyBtn text={shown} />
        {canEdit && <button className="sa-icon-btn" title="Edit" onClick={() => { setDraft(shown); setEditing(true) }}><Icon name="type" size={14} /></button>}
      </div>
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
      <div className="sa-asst-body">
        {m.thinking && (
          <div className="sa-think">
            <button onClick={() => setShowThink(!showThink)}>
              <Icon name={showThink ? 'chevronDown' : 'chevronRight'} size={13} />{m.streaming && !m.content ? 'Thinking…' : 'Thought process'}
            </button>
            {showThink && <div className="sa-think-text">{m.thinking}</div>}
          </div>
        )}
        {m.notice && <div className="sa-notice"><Icon name="alert" size={14} />{m.notice}</div>}
        {m.approvals?.filter((a) => a.state === 'pending').map((a) => <ApprovalCard key={a.id} a={a} />)}
        {m.tools?.filter((t) => ['bash', 'write_file', 'read_file', 'list_files'].includes(t.name)).length ? (
          <div className="sa-steps">{m.tools.filter((t) => ['bash', 'write_file', 'read_file', 'list_files'].includes(t.name)).map((t) => <AgentStep key={t.id} t={t} />)}</div>
        ) : null}
        {m.tools?.filter((t) => !['bash', 'write_file', 'read_file', 'list_files'].includes(t.name)).map((t) => (
          <div key={t.id} className="sa-tool">
            {t.status === 'running' ? <Icon name="loader" size={13} spin /> : <Icon name={t.name === 'web_search' ? 'zoomIn' : t.name === 'load_skill' ? 'layers' : 'eye'} size={13} />}
            <span>{t.name === 'web_search' ? `Searched the web: ${String(t.input.query ?? '')}` : t.name === 'load_skill' ? `Using skill: ${String(t.input.name ?? '')}` : `Read ${String(t.input.url ?? '')}`}</span>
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
            const fname = fileNameOf(s.lang)
            if (fname) return <FileCard key={i} name={fname} code={s.code} closed={s.closed} onOpen={() => onOpen(idx)} />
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
        {!m.streaming && (() => {
          const files = segments.flatMap((s) => s.kind === 'code' && s.closed && fileNameOf(s.lang) ? [{ name: fileNameOf(s.lang)!, content: s.code }] : [])
          return files.length > 1 ? <ZipButton files={files} /> : null
        })()}
        {m.wsFiles && m.wsFiles.files.length > 0 && <WorkspaceFiles ws={m.wsFiles.workspace} files={m.wsFiles.files} />}
        {m.error && <div className="sa-error"><Icon name="alert" size={14} />{m.error}</div>}
        {!m.streaming && (m.content || m.error) && (
          <div className="sa-actions">
            <CopyBtn text={m.content} />
            {last && <button className="sa-icon-btn" title="Retry" onClick={onRetry}><Icon name="repeat" size={14} /></button>}
          </div>
        )}
        {last && <div className={`sa-tail-mark ${m.streaming ? 'busy' : ''}`}><Icon name="sparkles" size={22} /></div>}
      </div>
    </div>
  )
}

function hostOf(url: string) { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url } }
function titleOf(code: string, lang: string) {
  const t = code.match(/<title[^>]*>([^<]{1,60})/i)?.[1]?.trim()
  return t || (lang === 'svg' ? 'SVG graphic' : 'Web page')
}

function fmtBytes(n: number) { return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB` }

function AgentStep({ t }: { t: ToolEvent }) {
  const [open, setOpen] = useState(false)
  const running = t.status === 'running'
  const failed = t.name === 'bash' && typeof t.code === 'number' && t.code !== 0
  const label = t.name === 'bash' ? String(t.input.command ?? '') : t.name === 'write_file' ? `Write ${String(t.input.path ?? '')}` : t.name === 'read_file' ? `Read ${String(t.input.path ?? '')}` : 'List files'
  const body = t.name === 'write_file' ? String(t.input.content ?? '') : t.output ?? ''
  return (
    <div className={`sa-step ${failed ? 'fail' : ''}`}>
      <button className="sa-step-head" onClick={() => setOpen(!open)}>
        <span className="sa-step-dot">{running ? <Icon name="loader" size={12} spin /> : failed ? <Icon name="x" size={11} /> : <Icon name="check" size={11} />}</span>
        <span className="sa-step-kind">{t.name === 'bash' ? 'Bash' : t.name === 'write_file' ? 'Create' : t.name === 'read_file' ? 'Read' : 'List'}</span>
        <code>{label.length > 140 ? label.slice(0, 140) + '…' : label}</code>
        {!running && body && <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />}
      </button>
      {open && body && <pre className="sa-step-out">{body}</pre>}
    </div>
  )
}

const EXT_COLOR: Record<FileKind, string> = { docx: '#2b579a', pdf: '#d93025', pptx: '#d24726', xlsx: '#1d6f42', html: '#e34c26', svg: '#ffb13b', md: '#6b7280', code: '#7c3aed' }

function FileCard({ name, code, closed, onOpen }: { name: string; code: string; closed: boolean; onOpen: () => void }) {
  const kind = kindOf(name)
  const [state, setState] = useState<'idle' | 'busy' | 'err'>('idle')
  const ext = (name.split('.').pop() ?? '').toUpperCase().slice(0, 4)
  return (
    <div className="sa-file-card">
      <button className="sa-file-main" onClick={onOpen}>
        <span className="sa-file-badge" style={{ background: EXT_COLOR[kind] }}>{closed ? ext : <Icon name="loader" size={16} spin />}</span>
        <span className="sa-file-meta"><b>{name}</b><small>{closed ? `${KIND_LABEL[kind]} · click to preview` : 'Writing…'}</small></span>
      </button>
      {closed && (
        <button className="sa-file-dl" title={`Download ${name}`} disabled={state === 'busy'} onClick={async () => {
          setState('busy')
          try { await downloadFile(name, code); setState('idle') } catch (e) { console.error(e); setState('err') }
        }}>
          {state === 'busy' ? <Icon name="loader" size={15} spin /> : <Icon name="download" size={15} />}<span>{state === 'err' ? 'Retry' : 'Download'}</span>
        </button>
      )}
    </div>
  )
}

function ArtifactPanel({ code, lang, closed, tab, setTab, onClose }: { code: string; lang: string; closed: boolean; tab: 'preview' | 'code'; setTab: (t: 'preview' | 'code') => void; onClose: () => void }) {
  const fname = fileNameOf(lang)
  const kind: FileKind = fname ? kindOf(fname) : lang === 'svg' ? 'svg' : 'html'
  const name = fname ?? `salmanai.${lang}`
  const [busy, setBusy] = useState(false)
  let preview: React.ReactNode
  if (kind === 'html' || kind === 'svg') preview = <iframe title="Preview" sandbox="allow-scripts allow-forms allow-modals allow-popups" srcDoc={kind === 'svg' ? `<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">${code}</body>` : code} />
  else if (kind === 'docx' || kind === 'pdf' || kind === 'md') preview = <div className="sa-paper-wrap"><div className={`sa-paper ${kind}`} dangerouslySetInnerHTML={{ __html: markdownToHtml(code) }} /></div>
  else if (kind === 'xlsx') preview = (
    <div className="sa-sheet-wrap">
      {parseSheets(code).map((sh) => (
        <div key={sh.name} className="sa-sheet">
          <div className="sa-sheet-name">{sh.name}</div>
          <div className="sa-sheet-scroll"><table><tbody>{sh.rows.map((r, ri) => <tr key={ri} className={ri === 0 ? 'head' : ''}><td className="rn">{ri + 1}</td>{r.map((c, ci) => <td key={ci} className={typeof c === 'number' ? 'num' : ''}>{String(c)}</td>)}</tr>)}</tbody></table></div>
        </div>
      ))}
    </div>
  )
  else if (kind === 'pptx') preview = (
    <div className="sa-slides">
      {parseSlides(code).map((sl, i) => (
        <div key={i} className={`sa-slide ${i === 0 ? 'cover' : ''}`}>
          <div className="sa-slide-inner"><h3>{sl.title}</h3>{sl.bullets.length > 0 && (i === 0 ? <p>{sl.bullets.join(' · ')}</p> : <ul>{sl.bullets.map((b, j) => <li key={j}>{b}</li>)}</ul>)}</div>
          <span className="sa-slide-no">{i + 1}</span>
        </div>
      ))}
    </div>
  )
  else preview = <pre className="sa-art-code"><code>{code}</code></pre>
  return (
    <section className="sa-artifact">
      <header>
        <div className="sa-art-title"><span className="sa-file-badge sm" style={{ background: EXT_COLOR[kind] }}>{(name.split('.').pop() ?? '').toUpperCase().slice(0, 4)}</span><span>{name}</span></div>
        <div className="sa-art-actions">
          <div className="sa-art-tabs">
            <button className={tab === 'preview' ? 'on' : ''} onClick={() => setTab('preview')}><Icon name="eye" size={14} /></button>
            <button className={tab === 'code' ? 'on' : ''} onClick={() => setTab('code')}>{'</>'}</button>
          </div>
          <CopyBtn text={code} />
          {kind === 'html' && <button className="sa-icon-btn" title="Print or save as PDF" onClick={() => {
            const html = code.includes('</body>') ? code.replace('</body>', '<script>window.addEventListener("load",()=>setTimeout(()=>print(),400))</script></body>') : code + '<script>window.addEventListener("load",()=>setTimeout(()=>print(),400))</script>'
            window.open(URL.createObjectURL(new Blob([html], { type: 'text/html' })), '_blank')
          }}><span>Print</span></button>}
          <button className="sa-btn sm" disabled={!closed || busy} onClick={async () => { setBusy(true); try { await downloadFile(name, code) } finally { setBusy(false) } }}>
            {busy ? <Icon name="loader" size={14} spin /> : <Icon name="download" size={14} />}<span>Download</span>
          </button>
          <button className="sa-icon-btn" title="Close" onClick={onClose}><Icon name="x" size={16} /></button>
        </div>
      </header>
      {tab === 'preview' ? preview : <pre className="sa-art-code"><code>{code}</code></pre>}
    </section>
  )
}

function ZipButton({ files }: { files: { name: string; content: string }[] }) {
  const [busy, setBusy] = useState(false)
  const zipName = (files[0].name.replace(/\.[^.]+$/, '') || 'SalmanAI_Files') + '.zip'
  return (
    <button className="sa-zip-btn" disabled={busy} onClick={async () => { setBusy(true); try { await downloadZip(zipName, files) } finally { setBusy(false) } }}>
      {busy ? <Icon name="loader" size={15} spin /> : <Icon name="download" size={15} />}Download all {files.length} files (.zip)
    </button>
  )
}

const MEDIA = { video: /\.(mp4|webm|mov|m4v)$/i, image: /\.(png|jpe?g|gif|webp|svg)$/i, audio: /\.(mp3|wav|m4a|ogg)$/i }

function WorkspaceFiles({ ws, files }: { ws: string; files: WsFile[] }) {
  const url = (p: string, inline = false) => `/api/chat-file?ws=${encodeURIComponent(ws)}&path=${encodeURIComponent(p)}${inline ? '&inline=1' : ''}`
  // Media made by the agent plays right in the chat (newest/largest first, max 6), like Claude shows outputs.
  const media = files.filter((f) => f.bytes > 0 && (MEDIA.video.test(f.path) || MEDIA.image.test(f.path) || MEDIA.audio.test(f.path))).slice(0, 6)
  return (
    <>
      {media.length > 0 && (
        <div className="sa-media">
          {media.map((f) => (
            <figure key={f.path} className="sa-media-item">
              {MEDIA.video.test(f.path) ? <video src={url(f.path, true)} controls playsInline preload="metadata" />
                : MEDIA.audio.test(f.path) ? <audio src={url(f.path, true)} controls preload="metadata" />
                : <img src={url(f.path, true)} alt={f.path} loading="lazy" />}
              <figcaption><span>{f.path}</span><a href={url(f.path)} title={`Download ${f.path}`}><Icon name="download" size={14} />Download</a></figcaption>
            </figure>
          ))}
        </div>
      )}
      <div className="sa-wsfiles">
        <div className="sa-wsfiles-head"><Icon name="folder" size={14} />Files created or changed ({files.length})</div>
        {files.slice(0, 40).map((f) => (
          <a key={f.path} href={url(f.path)} className="sa-wsfile">
            <span className="sa-file-ext">{(f.path.split('.').pop() ?? 'file').slice(0, 4).toUpperCase()}</span><span>{f.path}</span><small>{fmtBytes(f.bytes)}</small><Icon name="download" size={13} />
          </a>
        ))}
      </div>
    </>
  )
}

function ApprovalCard({ a }: { a: Approval }) {
  const [sent, setSent] = useState(false)
  const answer = async (allow: boolean, always = false) => {
    setSent(true)
    if (always) { try { localStorage.setItem('salmanai.autoApprove', '1') } catch { /* ignore */ } window.dispatchEvent(new Event('salmanai-autoapprove')) }
    await fetch('/api/chat-approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: a.id, allow, always }) }).catch(() => setSent(false))
  }
  const isCmd = a.name === 'bash'
  return (
    <div className="sa-approve">
      <div className="sa-approve-head"><Icon name="shield" size={15} />{isCmd ? 'Allow SalmanAI to run this command on your PC?' : `Allow SalmanAI to overwrite ${String(a.input.path ?? '')}?`}</div>
      <pre className="sa-approve-body">{isCmd ? String(a.input.command ?? '') : String(a.input.content ?? '')}</pre>
      <div className="sa-approve-actions">
        <button className="sa-btn-ghost" disabled={sent} onClick={() => void answer(false)}>Deny</button>
        <button className="sa-btn-ghost" disabled={sent} onClick={() => void answer(true, true)}>Always allow</button>
        <button className="sa-btn" disabled={sent} onClick={() => void answer(true)}>Allow</button>
      </div>
    </div>
  )
}
