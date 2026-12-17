import { Icon } from './Icon'

export interface WorkspaceShellProps {
  children: React.ReactNode
  onExit?: () => void
  className?: string
}

export function WorkspaceShell({ children, onExit, className }: WorkspaceShellProps) {
  return (
    <div className={`fc-workspace ${className ?? ''}`} style={{ minHeight: '100vh', background: 'var(--fc-bg)', color: 'var(--fc-text)' }}>
      {onExit && (
        <button className="fc-exit" onClick={onExit} title="Back">
          <Icon name="arrowLeft" size={14} />
        </button>
      )}
      <div className="fc-workspace-inner">{children}</div>
    </div>
  )
}
