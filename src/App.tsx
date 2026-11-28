import { useState } from 'react'
import Editor from './editor/Editor'
import Landing from './landing/Landing'

interface Session {
  id: number
  file: File
  prompt: string
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null)

  if (!session) return <Landing onStart={(file, prompt) => setSession({ id: Date.now(), file, prompt })} />

  return <Editor key={session.id} file={session.file} initialPrompt={session.prompt} onExit={() => setSession(null)} onReplace={(file) => setSession({ id: Date.now(), file, prompt: '' })} />
}
