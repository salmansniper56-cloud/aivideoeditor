import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../components/Icon'

type Stat = { label: string; value: string | number; trend: string; icon: React.ComponentProps<typeof Icon>['name']; color: string }

const STATS: Stat[] = [
  { label: 'Projects', value: '0', trend: '+0 today', icon: 'film', color: '#22d3ee' },
  { label: 'Edits', value: '0', trend: '+0 today', icon: 'scissors', color: '#a78bfa' },
  { label: 'Exports', value: '0', trend: '+0 today', icon: 'download', color: '#22c55e' },
  { label: 'Agent Actions', value: '0', trend: 'Live', icon: 'zap', color: '#f472b6' },
]

export default function Dashboard({ onExit }: { onExit: () => void }) {
  const [activeTab, setActiveTab] = useState<'overview' | 'activity' | 'agent'>('overview')
  const [activity, setActivity] = useState<string[]>([])
  const [agentStatus, setAgentStatus] = useState<'idle' | 'working' | 'stopped'>('idle')
  const [agentMessage, setAgentMessage] = useState('')

  const log = useCallback((msg: string) => {
    setActivity((prev) => [`[${new Date().toLocaleTimeString()}] ${msg}`, ...prev.slice(0, 9)])
  }, [])

  useEffect(() => {
    const id = setInterval(() => {
      if (agentStatus === 'working' && Math.random() > 0.7) {
        log('Agent processing in background…')
      }
    }, 5000)
    return () => clearInterval(id)
  }, [agentStatus, log])

  return (
    <div className="dashboard">
      <div className="dashboard-bg">
        <div className="dashboard-orb orb-1" />
        <div className="dashboard-orb orb-2" />
      </div>

      <nav className="dashboard-nav">
        <button className="dashboard-back" onClick={onExit}>
          <Icon name="arrowLeft" size={15} /> FrameCut
        </button>
        <div className="dashboard-brand">
          <Icon name="scissors" size={18} />
          <span>FrameCut</span><b>Dashboard</b>
        </div>
        <div className="dashboard-status">
          <span className={`dot ${agentStatus === 'working' ? 'working' : agentStatus === 'idle' ? 'idle' : 'stopped'}`} />
          {agentStatus === 'working' ? 'Agent Working' : agentStatus === 'idle' ? 'Agent Idle' : 'Agent Stopped'}
        </div>
      </nav>

      <div className="dashboard-body">
        <aside className="dashboard-sidebar">
          <div className="dashboard-section">
            <h3>Overview</h3>
            <div className="dashboard-tabs">
              <button
                className={`dashboard-tab ${activeTab === 'overview' ? 'dashboard-tab-active' : ''}`}
                onClick={() => setActiveTab('overview')}
              >
                <Icon name="sparkles" size={14} /> Overview
              </button>
              <button
                className={`dashboard-tab ${activeTab === 'activity' ? 'dashboard-tab-active' : ''}`}
                onClick={() => setActiveTab('activity')}
              >
                <Icon name="messageSquare" size={14} /> Activity
              </button>
              <button
                className={`dashboard-tab ${activeTab === 'agent' ? 'dashboard-tab-active' : ''}`}
                onClick={() => setActiveTab('agent')}
              >
                <Icon name="zap" size={14} /> Agent
              </button>
            </div>
          </div>

          <div className="dashboard-section dashboard-quick">
            <h3>Quick Actions</h3>
            <div className="dashboard-actions">
              <button className="dashboard-btn primary" onClick={() => log('New project started')}>
                <Icon name="plus" size={14} /> New Project
              </button>
              <button className="dashboard-btn" onClick={() => log('Opened editor')}>
                <Icon name="scissors" size={14} /> Open Editor
              </button>
              <button className="dashboard-btn" onClick={() => log('Started export')}>
                <Icon name="download" size={14} /> Export Video
              </button>
            </div>
          </div>

          <div className="dashboard-section">
            <h3>Agent Controls</h3>
            <div className="dashboard-actions">
              <button
                className={`dashboard-btn ${agentStatus === 'working' ? 'dashboard-btn-danger' : 'dashboard-btn-primary'}`}
                onClick={() => {
                  setAgentStatus(agentStatus === 'working' ? 'stopped' : 'working')
                  log(agentStatus === 'working' ? 'Agent stopped' : 'Agent started working')
                }}
              >
                {agentStatus === 'working' ? <Icon name="pause" size={14} /> : <Icon name="play" size={14} />}
                {agentStatus === 'working' ? 'Pause Agent' : 'Start Agent'}
              </button>
              <button className="dashboard-btn" onClick={() => {
                setAgentStatus('idle')
                log('Agent reset to idle')
              }}>
                <Icon name="rotate" size={14} /> Reset
              </button>
            </div>
            {agentMessage && (
              <div className="dashboard-agent-msg">
                <Icon name="messageSquare" size={14} /> {agentMessage}
              </div>
            )}
          </div>
        </aside>

        <main className="dashboard-main">
          {activeTab === 'overview' && (
            <div className="dashboard-overview">
              <h2>System Overview</h2>
              <div className="dashboard-stats">
                {STATS.map((s) => (
                  <div key={s.label} className="dashboard-stat">
                    <div className="dashboard-stat-icon" style={{ background: `${s.color}15`, color: s.color }}>
                      <Icon name={s.icon} size={20} />
                    </div>
                    <div>
                      <div className="dashboard-stat-value">{s.value}</div>
                      <div className="dashboard-stat-label">{s.label}</div>
                      <div className="dashboard-stat-trend">{s.trend}</div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="dashboard-grid">
                <div className="dashboard-card">
                  <h3>Recent Projects</h3>
                  <div className="dashboard-empty">
                    <Icon name="film" size={32} />
                    <p>No projects yet</p>
                    <small>Start your first project from the intro screen</small>
                  </div>
                </div>
                <div className="dashboard-card">
                  <h3>System Health</h3>
                  <div className="dashboard-health">
                    <div className="dashboard-health-item">
                      <span>API Server</span>
                      <span className="dashboard-health-ok">Online</span>
                    </div>
                    <div className="dashboard-health-item">
                      <span>FFmpeg</span>
                      <span className="dashboard-health-ok">Ready</span>
                    </div>
                    <div className="dashboard-health-item">
                      <span>NVIDIA NIM</span>
                      <span className="dashboard-health-ok">Configured</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'activity' && (
            <div className="dashboard-activity">
              <h2>Live Activity</h2>
              <div className="dashboard-activity-list">
                {activity.length > 0 ? (
                  activity.map((item, i) => (
                    <div key={i} className="dashboard-activity-item">
                      <span className="dashboard-activity-time">{item.split(']')[0].slice(1)}</span>
                      <span className="dashboard-activity-text">{item.split('] ')[1]}</span>
                    </div>
                  ))
                ) : (
                  <div className="dashboard-empty">
                    <Icon name="messageSquare" size={32} />
                    <p>No activity yet</p>
                    <small>Start using FrameCut to see live activity</small>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'agent' && (
            <div className="dashboard-agent">
              <h2>Admin Agent</h2>
              <div className="dashboard-card">
                <h3>Agent Status</h3>
                <div className="dashboard-agent-status">
                  <span className={`dot ${agentStatus === 'working' ? 'working' : 'idle'}`} />
                  <span>{agentStatus === 'working' ? 'Currently editing files' : 'Waiting for commands'}</span>
                </div>
                <div className="dashboard-agent-actions">
                  <button className="dashboard-btn primary" onClick={() => {
                    setAgentStatus('working')
                    setAgentMessage('Agent is now active and monitoring file changes')
                    log('Agent activated')
                  }}>
                    <Icon name="play" size={14} /> Activate Agent
                  </button>
                  <button className="dashboard-btn" onClick={() => {
                    setAgentStatus('stopped')
                    setAgentMessage('')
                    log('Agent deactivated')
                  }}>
                    <Icon name="pause" size={14} /> Stop Agent
                  </button>
                </div>
                {agentMessage && (
                  <div className="dashboard-agent-msg mt-3">
                    <Icon name="messageSquare" size={14} /> {agentMessage}
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
