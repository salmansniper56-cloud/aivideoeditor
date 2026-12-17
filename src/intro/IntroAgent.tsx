import { useCallback, useState } from 'react'
import { IntroTemplate } from './types'
import { generatePlan, generateScript } from './api'

export function useIntroAgent() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const analyze = useCallback(async (prompt: string, context: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    try {
      const p = await generatePlan(prompt, context)
      return p
    } catch (e) {
      setError((e as Error).message)
      return null
    } finally {
      setBusy(false)
    }
  }, [])

  const writeScript = useCallback(async (template: IntroTemplate, company: string, tagline: string, duration: number) => {
    setBusy(true)
    setError('')
    try {
      const script = await generateScript(template, company, tagline, duration)
      return script
    } catch (e) {
      setError((e as Error).message)
      return null
    } finally {
      setBusy(false)
    }
  }, [])

  return { busy, error, analyze, writeScript }
}

const componentRegistry = new Map<string, React.ComponentType<any>>()

export function registerIntroComponent(id: string, component: React.ComponentType<any>) {
  componentRegistry.set(id, component)
}

export function IntroComponent({ id, props }: { id: string; props: Record<string, unknown> }) {
  const Comp = componentRegistry.get(id)
  if (!Comp) return null
  return <Comp {...props} />
}
