import { useEffect, useState } from 'react'
import AdminChat from './admin/AdminChat'
import AutoEditStudio from './autoedit/AutoEditStudio'
import { LandingExperience } from './components/LandingExperience'
import { CreativeWorkspace } from './components/CreativeWorkspace'
import AgentStudio from './agent/AgentStudio'
import LearningStudio from './learning/LearningStudio'

const AUTO_EDIT_HASH = '#/auto-edit'
const LEARNING_HASH = '#/learning'
const ADMIN_HASH = '#/admin'
const AGENT_HASH = '#/agent'

export default function App() {
  const [autoEdit, setAutoEdit] = useState(() => window.location.hash === AUTO_EDIT_HASH)
  const [learning, setLearning] = useState(() => window.location.hash === LEARNING_HASH)
  const [admin, setAdmin] = useState(() => window.location.hash === ADMIN_HASH)
  const [agent, setAgent] = useState(() => window.location.hash === AGENT_HASH)
  const [workspace, setWorkspace] = useState(false)

  useEffect(() => {
    const onHash = () => {
      setAutoEdit(window.location.hash === AUTO_EDIT_HASH)
      setLearning(window.location.hash === LEARNING_HASH)
      setAdmin(window.location.hash === ADMIN_HASH)
      setAgent(window.location.hash === AGENT_HASH)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const closeAutoEdit = () => {
    history.pushState(null, '', window.location.pathname + window.location.search)
    setAutoEdit(false)
  }

  const closeLearning = () => {
    history.pushState(null, '', window.location.pathname + window.location.search)
    setLearning(false)
  }

  const closeAdmin = () => {
    history.pushState(null, '', window.location.pathname + window.location.search)
    setAdmin(false)
  }

  const closeAgent = () => {
    history.pushState(null, '', window.location.pathname + window.location.search)
    setAgent(false)
  }

  const closeWorkspace = () => setWorkspace(false)

  if (admin) return <AdminChat onExit={closeAdmin} />
  if (agent) return <AgentStudio onExit={closeAgent} />
  if (learning) return <LearningStudio onExit={closeLearning} />
  if (autoEdit) return <AutoEditStudio onExit={closeAutoEdit} />

  if (workspace) return <CreativeWorkspace onExit={closeWorkspace} />

  return (
    <LandingExperience
      onStart={() => setWorkspace(true)}
      onExplore={() => setWorkspace(true)}
    />
  )
}
