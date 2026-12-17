import { useState } from 'react'
import { Icon } from './Icon'

export type AgentActivity = {
  id: string
  status: 'thinking' | 'working' | 'done' | 'error'
  title: string
  description?: string
  progress?: number
}

export interface AgentActivityPanelProps {
  activities: AgentActivity[]
  onCancel?: () => void
}

export function AgentActivityPanel({ activities, onCancel }: AgentActivityPanelProps) {
  const [expanded, setExpanded] = useState(true)

  return (
    <div className="fc-agent-panel">
      <div className="fc-agent-header" onClick={() => setExpanded(!expanded)}>
        <Icon name="zap" size={14} />
        <span>AI Agent</span>
        <span className="fc-agent-status">{activities.length > 0 ? activities[activities.length - 1]?.status ?? 'idle' : 'idle'}</span>
        <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
      </div>
      {expanded && (
        <div className="fc-agent-list">
          {activities.length === 0 ? (
            <div className="fc-agent-empty">
              <Icon name="sparkles" size={16} />
              <span>Ready to create. Describe your vision.</span>
            </div>
          ) : (
            activities.map((activity) => (
              <div key={activity.id} className={`fc-agent-item ${activity.status}`}>
                <div className="fc-agent-item-icon">
                  {activity.status === 'working' ? <Icon name="loader" size={14} spin /> : activity.status === 'done' ? <Icon name="check" size={14} /> : activity.status === 'error' ? <Icon name="alert" size={14} /> : <Icon name="sparkles" size={14} />}
                </div>
                <div className="fc-agent-item-content">
                  <div className="fc-agent-item-title">{activity.title}</div>
                  {activity.description && <div className="fc-agent-item-desc">{activity.description}</div>}
                  {activity.progress !== undefined && (
                    <div className="fc-agent-progress">
                      <div className="fc-agent-progress-bar" style={{ width: `${activity.progress}%` }} />
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}
      {onCancel && activities.some((a) => a.status === 'working') && (
        <button className="fc-agent-cancel" onClick={onCancel}>
          <Icon name="x" size={12} /> Cancel
        </button>
      )}
    </div>
  )
}
