import { useState } from 'react'
import { Icon } from '../components/Icon'
import { artifactUrl, createAgentPlan, runAgentTask, type AgentPlan, type AgentTaskResult } from './api'
import './agent.css'

const STARTERS = [
  'Build a polished landing page for my SaaS and deploy it.',
  'Read this repository, fix the failing tests, and open a pull request.',
  'Create a professional proposal as PDF and Word from this brief.',
  'Turn my raw clips into a short vertical product video with captions.',
]

export default function AgentStudio({ onExit }: { onExit: () => void }) {
  const [prompt, setPrompt] = useState('')
  const [plan, setPlan] = useState<AgentPlan | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<AgentTaskResult | null>(null)

  const submit = async (value = prompt) => {
    const text = value.trim()
    if (!text || busy) return
    setBusy(true)
    setError('')
    try {
      setPlan(await createAgentPlan(text))
      setResult(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not reach the agent.')
    } finally {
      setBusy(false)
    }
  }

  const run = async () => {
    if (!prompt.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      setResult(await runAgentTask(prompt.trim()))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not start the workspace.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="agent-studio">
      <header className="agent-topbar">
        <button className="agent-back" onClick={onExit}><Icon name="arrowLeft" size={15} /> FrameCut</button>
        <div className="agent-brand"><Icon name="sparkles" size={18} /> <strong>FrameCut Agent</strong><span>Nemotron powered</span></div>
        <span className="agent-status"><i /> Cloud workspace</span>
      </header>

      <section className="agent-layout">
        <aside className="agent-sidebar">
          <button className="agent-new" onClick={() => { setPlan(null); setPrompt(''); setError(''); setResult(null) }}><Icon name="plus" size={16} /> New task</button>
          <div className="agent-side-group"><small>WORKSPACE</small><button className="selected"><Icon name="folder" size={15} /> My project</button><button><Icon name="video" size={15} /> Media assets</button><button><Icon name="download" size={15} /> Deliverables</button></div>
          <div className="agent-side-group"><small>CAPABILITIES</small><button>Code & terminal</button><button>Web research</button><button>Files & documents</button><button>Video production</button><button>Skills & integrations</button></div>
          <div className="agent-security"><Icon name="shield" size={16} />
            <span>Every task runs in an isolated workspace. External changes need approval.</span>
          </div>
        </aside>

        <section className="agent-main">
          <div className="agent-hero">
            <div className="agent-orb"><Icon name="sparkles" size={26} /></div>
            <h1>What should I build?</h1>
            <p>Give the agent a goal. It plans, researches, writes files, runs tools, verifies its work and delivers the result.</p>
          </div>
          <div className="agent-composer">
            <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit() } }} placeholder="Describe the outcome you want…" rows={4} />
            <div className="agent-composer-foot"><span><Icon name="folder" size={14} /> Connect a repository or upload files</span><button disabled={!prompt.trim() || busy} onClick={() => void submit()}>{busy ? <Icon name="loader" size={16} spin /> : <>Plan task <Icon name="arrowRight" size={16} /></>}</button></div>
          </div>
          {!plan && !error && <div className="agent-starters">{STARTERS.map((starter) => <button key={starter} onClick={() => { setPrompt(starter); void submit(starter) }}>{starter}</button>)}</div>}
          {error && <div className="agent-error"><Icon name="alert" size={16} /> {error}</div>}
          {plan && <article className="agent-plan"><div className="agent-plan-head"><div><small>AGENT PLAN</small><h2>{plan.summary}</h2></div><span>Nemotron</span></div><ol>{plan.steps.map((step, index) => <li key={`${step.title}-${index}`}><b>{step.title}</b><p>{step.detail}</p><code>{step.tool}</code></li>)}</ol>{plan.needsApproval.length > 0 && <div className="agent-approval"><Icon name="shield" size={16} /><div><b>Approval required before external actions</b><p>{plan.needsApproval.join(' · ')}</p></div></div>}<div className="agent-run"><span>Plan looks right?</span><button onClick={() => void run()} disabled={busy}>{busy ? 'Working…' : 'Start in cloud workspace'} <Icon name="arrowRight" size={15} /></button></div></article>}
          {result && <article className="agent-result"><b>{result.summary}</b>{result.events.map((event, index) => <div key={`${event.type}-${index}`}><code>{event.type}</code><span>{event.summary}</span></div>)}{!!result.artifacts?.length && <section className="agent-artifacts"><strong>Deliverables</strong>{result.artifacts.map((artifact) => <a key={artifact.path} href={artifactUrl(result.workspace, artifact.path)}><Icon name="download" size={13} /><span>{artifact.path}</span><small>{Math.max(1, Math.round(artifact.bytes / 1024))} KB</small></a>)}</section>}</article>}
        </section>

        <aside className="agent-right"><div className="agent-right-title"><Icon name="rows" size={15} /> Activity</div><div className="agent-empty-activity"><Icon name="zap" size={21} /><b>Ready to work</b><span>Planning, file edits, commands, downloads and deliverables will appear here live.</span></div></aside>
      </section>
    </main>
  )
}
