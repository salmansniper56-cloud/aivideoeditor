import { useEffect, useState } from 'react'
import AdminChat from './admin/AdminChat'
import AutoEditStudio from './autoedit/AutoEditStudio'
import Editor from './editor/Editor'
import Landing from './landing/Landing'
import LearningStudio from './learning/LearningStudio'

interface Session {
  id: number
  file: File
  prompt: string
}

const AUTO_EDIT_HASH = '#/auto-edit'
const LEARNING_HASH = '#/learning'
const ADMIN_HASH = '#/admin'

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [autoEdit, setAutoEdit] = useState(() => window.location.hash === AUTO_EDIT_HASH)
  const [learning, setLearning] = useState(() => window.location.hash === LEARNING_HASH)
  const [admin, setAdmin] = useState(() => window.location.hash === ADMIN_HASH)

  useEffect(() => {
    const onHash = () => {
      setAutoEdit(window.location.hash === AUTO_EDIT_HASH)
      setLearning(window.location.hash === LEARNING_HASH)
      setAdmin(window.location.hash === ADMIN_HASH)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const openAutoEdit = () => {
    window.location.hash = AUTO_EDIT_HASH
    window.scrollTo(0, 0)
  }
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

  if (admin) return <AdminChat onExit={closeAdmin} />
  if (learning) return <LearningStudio onExit={closeLearning} />
  if (autoEdit) return <AutoEditStudio onExit={closeAutoEdit} />

  if (!session) return <Landing onStart={(file, prompt) => setSession({ id: Date.now(), file, prompt })} onAutoEdit={openAutoEdit} />

  return <Editor key={session.id} file={session.file} initialPrompt={session.prompt} onExit={() => setSession(null)} onReplace={(file) => setSession({ id: Date.now(), file, prompt: '' })} />
}
