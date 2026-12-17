export type IntroTemplate = 'tech' | 'corporate' | 'creative' | 'minimal'

export type IntroPanel =
  | 'welcome'
  | 'script'
  | 'template'
  | 'assets'
  | 'preview'
  | 'render'

export interface IntroScene {
  id: string
  title: string
  voiceover: string
  text: string
  duration: number
  visual: string
  motion: string
}

export interface IntroScript {
  title: string
  company: string
  tagline: string
  scenes: IntroScene[]
  music: string
  look: string
  duration: number
}

export interface IntroState {
  step: IntroPanel
  template: IntroTemplate | null
  script: IntroScript | null
  assets: { logo?: File; brandColor?: string; clips: File[] }
  edl: any | null
  result: any | null
  agentMessage: string
  busy: boolean
}

export interface IntroComponentDef {
  id: string
  name: string
  props: Record<string, unknown>
  visible: boolean
}
