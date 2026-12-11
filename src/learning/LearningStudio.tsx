import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../components/Icon'
import { learningApi, type LearningState, type Proposal } from './api'
import './learning.css'

type Tab = 'techniques' | 'looks' | 'code' | 'activity'

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString() : '—')
const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

export default function LearningStudio({ onExit }: { onExit: () => void }) {
  const [data, setData] = useState<LearningState | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [tab, setTab] = useState<Tab>('techniques')
  const [topic, setTopic] = useState('')
  const [busy, setBusy] = useState('')

  const refresh = useCallback(async () => {
    try {
      setData(await learningApi.state())
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, data?.status.running ? 2000 : 10000)
    return () => clearInterval(timer)
  }, [refresh, data?.status.running])

  const act = async (label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(label)
    setNotice('')
    try {
      await fn()
      if (done) setNotice(done)
      await refresh()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  const status = data?.status
  const pending = data?.proposals.filter((p) => p.status === 'pending') ?? []

  return (
    <div className="lr">
      <header className="lr-top">
        <button className="lr-back" onClick={onExit}>
          <Icon name="arrowLeft" size={16} /> Back
        </button>
        <div className="lr-title">
          <Icon name="sparkles" size={18} /> AI Learning
        </div>
        <div className="lr-top-actions">
          {status?.running ? (
            <button className="lr-btn" onClick={() => act('cancel', learningApi.cancel)}>
              <Icon name="x" size={14} /> Stop
            </button>
          ) : (
            <button className="lr-btn primary" disabled={!status?.configured || Boolean(busy)} onClick={() => act('run', () => learningApi.run(topic.trim() || undefined), 'Learning run started.')}>
              <Icon name="zap" size={14} /> {topic.trim() ? 'Research this topic' : 'Learn now'}
            </button>
          )}
        </div>
      </header>

      <main className="lr-main">
        {error && <div className="lr-alert">{error}</div>}
        {notice && <div className="lr-notice">{notice}</div>}
        {status && !status.configured && <div className="lr-alert">Set NVIDIA_API_KEY in .env and restart "npm run api" so FrameCut can study what it reads.</div>}

        {status && (
          <section className="lr-stats">
            <div>
              <b>{status.counts.activeTechniques}</b>
              <span>techniques in use</span>
            </div>
            <div>
              <b>{status.counts.looks}</b>
              <span>learned color looks</span>
            </div>
            <div>
              <b>{status.counts.pendingProposals}</b>
              <span>code changes to review</span>
            </div>
            <div>
              <b>{status.counts.pagesRead}</b>
              <span>pages read</span>
            </div>
            <div className="lr-sched">
              <span className={`lr-dot ${status.running ? 'on' : ''}`} />
              {status.running ? 'Learning now…' : status.enabled ? `Next run ${when(status.nextRunAt)} · every ${status.intervalHours}h` : 'Automatic learning is off'}
              <small>search: {status.searchProvider}</small>
            </div>
          </section>
        )}

        <section className="lr-topic">
          <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Optional: something specific to research, e.g. “speed ramp transitions for car reels”" />
          <button className="lr-btn" disabled={!topic.trim()} onClick={() => act('topic', async () => { await learningApi.addTopic(topic.trim()); setTopic('') }, 'Added to the topics FrameCut studies regularly.')}>
            <Icon name="plus" size={14} /> Study regularly
          </button>
        </section>

        <nav className="lr-tabs">
          {(
            [
              ['techniques', `Techniques (${data?.techniques.length ?? 0})`],
              ['looks', `Color looks (${data?.looks.length ?? 0})`],
              ['code', `Code changes${pending.length ? ` · ${pending.length} new` : ''}`],
              ['activity', 'Activity'],
            ] as [Tab, string][]
          ).map(([id, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </nav>

        {tab === 'techniques' && (
          <section className="lr-list">
            {!data?.techniques.length && <p className="lr-empty">Nothing learned yet. Press “Learn now” to start.</p>}
            {[...(data?.techniques ?? [])].reverse().map((t) => (
              <article key={t.id} className={`lr-card ${t.enabled ? '' : 'off'}`}>
                <div className="lr-card-head">
                  <span className="lr-tag">{t.category}</span>
                  <h3>{t.title}</h3>
                  <span className="lr-conf" title="confidence">{'●'.repeat(t.confidence)}{'○'.repeat(5 - t.confidence)}</span>
                </div>
                <p>{t.rule}</p>
                {t.whenToUse && <p className="lr-muted">When: {t.whenToUse}</p>}
                <div className="lr-card-foot">
                  <span className="lr-muted">
                    {t.sources.slice(0, 3).map((s) => (
                      <a key={s.url} href={s.url} target="_blank" rel="noreferrer">
                        {host(s.url)}
                      </a>
                    ))}
                    {t.sources.length > 3 && ` +${t.sources.length - 3}`}
                    {t.usedCount > 0 && ` · used in ${t.usedCount} edits`}
                  </span>
                  <label className="lr-switch">
                    <input type="checkbox" checked={t.enabled} onChange={(e) => act(t.id, () => learningApi.setTechnique(t.id, { enabled: e.target.checked }))} />
                    {t.enabled ? 'In use' : 'Off'}
                  </label>
                  <button className="lr-icon" title="Delete" onClick={() => act(t.id, () => learningApi.deleteTechnique(t.id))}>
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </article>
            ))}
          </section>
        )}

        {tab === 'looks' && (
          <section className="lr-list">
            {!data?.looks.length && <p className="lr-empty">No learned looks yet. Looks are only kept after FFmpeg accepts them on a test clip.</p>}
            {data?.looks.map((l) => (
              <article key={l.id} className={`lr-card ${l.enabled ? '' : 'off'}`}>
                <div className="lr-card-head">
                  <span className="lr-tag">look</span>
                  <h3>{l.name}</h3>
                </div>
                <p>{l.description}</p>
                <code className="lr-code">{l.filter}</code>
                <div className="lr-card-foot">
                  <span className="lr-muted">
                    <a href={l.source.url} target="_blank" rel="noreferrer">
                      {host(l.source.url)}
                    </a>
                  </span>
                  <label className="lr-switch">
                    <input type="checkbox" checked={l.enabled} onChange={(e) => act(l.id, () => learningApi.setLook(l.id, { enabled: e.target.checked }))} />
                    {l.enabled ? 'Available' : 'Off'}
                  </label>
                  <button className="lr-icon" title="Delete" onClick={() => act(l.id, () => learningApi.deleteLook(l.id))}>
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </article>
            ))}
          </section>
        )}

        {tab === 'code' && (
          <section className="lr-list">
            <p className="lr-muted lr-explain">
              When FrameCut finds a feature it doesn’t have, it drafts a change to <code>director.mjs</code> / <code>render.mjs</code>. Nothing changes until you press Apply. Applied changes are syntax-checked, undone automatically if they fail, and can be rolled back. Restart <code>npm run api</code> after applying.
            </p>
            {!data?.proposals.length && <p className="lr-empty">No code changes proposed yet.</p>}
            {[...(data?.proposals ?? [])].reverse().map((p) => (
              <ProposalCard key={p.id} proposal={p} busy={busy === p.id} onAction={(action) => act(p.id, () => learningApi.proposal(p.id, action), action === 'reject' ? 'Proposal rejected.' : 'Done. Restart “npm run api” to load the change.')} />
            ))}
          </section>
        )}

        {tab === 'activity' && (
          <section className="lr-activity">
            <div className="lr-log">
              {[...(status?.log ?? [])].reverse().map((line, i) => (
                <div key={i}>
                  <time>{new Date(line.at).toLocaleTimeString()}</time> {line.message}
                </div>
              ))}
              {!status?.log.length && <p className="lr-empty">No activity since the API server started.</p>}
            </div>
            <h4>Recent runs</h4>
            {data?.runs.map((r) => (
              <div key={r.id} className="lr-run">
                <b>{when(r.startedAt)}</b> — {r.topics.join(', ')}
                <span className="lr-muted">
                  {' '}
                  · {r.pages} pages · +{r.newTechniques} techniques · +{r.newLooks} looks · +{r.newProposals} code{r.errors.length ? ` · ${r.errors.length} errors` : ''}
                </span>
              </div>
            ))}
            <h4>Topics studied in rotation</h4>
            <div className="lr-topics">
              {status?.topics.map((t) => (
                <span key={t}>
                  {t}
                  <button title="Remove (custom topics only)" onClick={() => act('topic', () => learningApi.removeTopic(t))}>
                    <Icon name="x" size={11} />
                  </button>
                </span>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  )
}

function ProposalCard({ proposal: p, busy, onAction }: { proposal: Proposal; busy: boolean; onAction: (a: 'apply' | 'reject' | 'rollback') => void }) {
  const [open, setOpen] = useState(p.status === 'pending')
  return (
    <article className={`lr-card proposal ${p.status}`}>
      <div className="lr-card-head">
        <span className={`lr-tag status-${p.status}`}>{p.status}</span>
        <h3>{p.title}</h3>
        <button className="lr-icon" onClick={() => setOpen(!open)}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
        </button>
      </div>
      <p>{p.summary}</p>
      {p.idea.source && (
        <p className="lr-muted">
          Idea from{' '}
          <a href={p.idea.source.url} target="_blank" rel="noreferrer">
            {host(p.idea.source.url)}
          </a>
          : {p.idea.description}
        </p>
      )}
      {p.risk.length > 0 && (
        <div className="lr-alert small">
          <Icon name="shield" size={14} /> Blocked from one-click apply — this change {p.risk.join('; ')}.
        </div>
      )}
      {p.error && <pre className="lr-code err">{p.error}</pre>}
      {open &&
        p.edits.map((e, i) => (
          <div key={i} className="lr-diff">
            <div className="lr-diff-file">{e.file}</div>
            <pre className="del">{e.search}</pre>
            <pre className="add">{e.replace}</pre>
          </div>
        ))}
      <div className="lr-card-foot">
        <span className="lr-muted">{when(p.createdAt)}</span>
        {p.status === 'pending' && (
          <>
            <button className="lr-btn" disabled={busy} onClick={() => onAction('reject')}>
              Reject
            </button>
            <button className="lr-btn primary" disabled={busy || p.risk.length > 0} onClick={() => onAction('apply')}>
              <Icon name="check" size={14} /> Apply change
            </button>
          </>
        )}
        {p.status === 'failed' && (
          <button className="lr-btn" disabled={busy} onClick={() => onAction('reject')}>
            Dismiss
          </button>
        )}
        {p.status === 'applied' && (
          <button className="lr-btn" disabled={busy} onClick={() => onAction('rollback')}>
            <Icon name="undo" size={14} /> Roll back
          </button>
        )}
      </div>
    </article>
  )
}
