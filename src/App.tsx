import { useEffect, useState } from 'react'
import AdminChat from './admin/AdminChat'
import AutoEditStudio from './autoedit/AutoEditStudio'
import { LandingExperience } from './components/LandingExperience'
import { CreativeWorkspace } from './components/CreativeWorkspace'
import AgentStudio from './agent/AgentStudio'
import LearningStudio from './learning/LearningStudio'
import ChatApp from './chat/ChatApp'

// "/" is the SalmanAI chat. Other tools live behind hash routes.
export default function App() {
  const [hash, setHash] = useState(() => window.location.hash)

  useEffect(() => {
    const onHash = () => setHash(window.location.hash)
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const go = (next: string) => {
    if (next) window.location.hash = next
    else { history.pushState(null, '', window.location.pathname + window.location.search); setHash('') }
  }
  const home = () => go('')

  switch (hash) {
    case '#/admin': return <AdminChat onExit={home} />
    case '#/agent': return <AgentStudio onExit={home} />
    case '#/learning': return <LearningStudio onExit={home} />
    case '#/auto-edit': return <AutoEditStudio onExit={home} />
    case '#/studio': return <CreativeWorkspace onExit={home} />
    case '#/home': return <LandingExperience onStart={() => go('#/studio')} onExplore={() => go('')} />
    default: return <ChatApp onNavigate={go} />
  }
}
