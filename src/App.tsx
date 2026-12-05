import { useEffect, useState } from 'react'
import AutoEditStudio from './autoedit/AutoEditStudio'
import Editor from './editor/Editor'
import Landing from './landing/Landing'

interface Session {
  id: number
  file: File
  prompt: string
}

const AUTO_EDIT_HASH = '#/auto-edit'

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [autoEdit, setAutoEdit] = useState(() => window.location.hash === AUTO_EDIT_HASH)

  useEffect(() => {
    const onHash = () => setAutoEdit(window.location.hash === AUTO_EDIT_HASH)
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

  if (autoEdit) return <AutoEditStudio onExit={closeAutoEdit} />

  if (!session) return <Landing onStart={(file, prompt) => setSession({ id: Date.now(), file, prompt })} onAutoEdit={openAutoEdit} />

  return <Editor key={session.id} file={session.file} initialPrompt={session.prompt} onExit={() => setSession(null)} onReplace={(file) => setSession({ id: Date.now(), file, prompt: '' })} />
}
