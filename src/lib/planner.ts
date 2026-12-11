import type { AspectId, CaptionStyle, FitMode, LookId } from './types'

export interface Intent {
  removePauses?: { minSilence: number; aggressive: boolean }
  removeFillers?: boolean
  targetDuration?: number
  highlights?: boolean
  aspect?: AspectId
  fit?: FitMode
  captions?: { style?: CaptionStyle; language?: string; task?: 'transcribe' | 'translate' }
  captionsOff?: boolean
  faceTracking?: boolean
  title?: { text?: string }
  titleOff?: boolean
  look?: LookId
  zoom?: boolean
  speed?: number
  volume?: number
  mute?: boolean
  unmute?: boolean
  normalize?: boolean
  enhanceAudio?: boolean
  restoreCuts?: boolean
  reset?: boolean
  unsupported: string[]
}

export const LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'hi', name: 'Hindi' },
  { code: 'ur', name: 'Urdu' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'it', name: 'Italian' },
  { code: 'ar', name: 'Arabic' },
  { code: 'bn', name: 'Bengali' },
  { code: 'pa', name: 'Punjabi' },
  { code: 'ta', name: 'Tamil' },
  { code: 'tr', name: 'Turkish' },
  { code: 'ru', name: 'Russian' },
  { code: 'id', name: 'Indonesian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'zh', name: 'Chinese' },
  { code: 'nl', name: 'Dutch' },
  { code: 'pl', name: 'Polish' },
]

export function languageName(code: string) {
  return LANGUAGES.find((language) => language.code === code)?.name ?? code
}

const UNSUPPORTED: [RegExp, string][] = [
  [/\b(background music|add (some )?music|soundtrack|music|bgm|beats?)\b/, 'background music'],
  [/\b(sound effects?|sfx|whoosh(es)?)\b/, 'sound effects'],
  [/\b(voice ?over|narrat(e|ion|or)|text[- ]to[- ]speech|tts|ai voice)\b/, 'AI voiceover'],
  [/\b(b-?roll|stock (footage|videos?|clips?|images?|photos?))\b/, 'stock footage'],
  [/\b(avatars?)\b/, 'AI avatars'],
  [/\b(generate (a |an |new )?(video|image|scene|clip|shot)s?|text[- ]to[- ]video|ai[- ]generated (video|footage|images?))\b/, 'generative video'],
  [/\b(last take|final take|script[- ]aligned|match (the )?(spoken (words|dialogue)|transcript) to (the )?script|edit (the )?(video|footage) against (the )?(provided |following )?script)\b/, 'script-based take selection'],
  [/\b(storyboards?|shot[- ]by[- ]shot (plans?|boards?)|storyboard variations?)\b/, 'storyboard generation'],
  [/\b(higgsfield|relight(ing)?|change the camera angle|new camera angle)\b/, 'generative video transformations'],
  [/\b(save (this )?(workflow|edit style) as (a )?skill|create (a )?(personal )?(video[- ]editing )?skill)\b/, 'saving reusable editing skills'],
  [/\b(remove (the )?background(?! noise)|background removal|green ?screen|replace (the )?background|remove (the )?(objects?|person|people|watermarks?|logos?)|erase)\b/, 'background and object removal'],
  [/\b(stickers?|emojis?|gifs?)\b/, 'stickers and emojis'],
]

const has = (text: string, pattern: RegExp) => pattern.test(text)

/** Turns a plain-language request into concrete edit operations. */
export function parsePrompt(prompt: string): Intent {
  const text = ` ${prompt.toLowerCase().replace(/[’‘]/g, "'")} `
  const intent: Intent = { unsupported: [] }

  if (has(text, /\b(start over|reset (everything|all|the edits?)|revert (to|back to) (the )?original|undo everything|back to (the )?original)\b/)) intent.reset = true
  if (has(text, /\b(restore|bring back|put back|undo (the )?cuts|keep everything|add back)\b/)) intent.restoreCuts = true

  const viral = has(text, /\b(viral|crazy|engaging|hype|energetic|exciting|dynamic edit|tiktok style|reels? style|shorts style|mr ?beast|hormozi|fast[- ]paced|snappy|punchy|retention|hook|high retention)\b/)
  const pacing = has(
    text,
    /\b(silences?|silent parts|pauses?|dead air|gaps?|tighten|jump ?cuts?|boring|useless|unnecessary|awkward|remove (the )?(useless|boring|unnecessary|empty) (parts?|bits?|sections?|moments?))\b/,
  )
  if (viral || pacing) {
    const aggressive = viral || has(text, /\b(aggressive|tight|tighter|fast|snappy|every pause|all (the )?pauses)\b/)
    intent.removePauses = { aggressive, minSilence: aggressive ? 0.3 : 0.5 }
  }
  // Viral-style: auto-enable captions, zoom, fast pacing
  if (viral) {
    intent.captions = { style: 'bold', task: 'transcribe' }
    intent.zoom = true
    intent.speed = intent.speed ?? 1.15
    intent.look = intent.look ?? 'vibrant'
    intent.aspect = intent.aspect ?? '9:16'
    intent.fit = intent.fit ?? 'crop'
  }
  // Hormozi/Alex Hormozi style: bold yellow captions, fast cuts, zoom
  if (has(text, /\b(hormozi|alex hormozi|bold (yellow|caption)|karaoke caption|highlight caption)\b/)) {
    intent.captions = { style: 'highlight', task: 'transcribe' }
    intent.zoom = true
    intent.removePauses = { aggressive: true, minSilence: 0.3 }
    intent.speed = intent.speed ?? 1.2
  }
  // MrBeast style: high energy, fast pacing, retention focus
  if (has(text, /\b(mr ?beast|mrbeast|beast style|high retention|retention edit)\b/)) {
    intent.removePauses = { aggressive: true, minSilence: 0.25 }
    intent.highlights = true
    intent.captions = { style: 'bold', task: 'transcribe' }
    intent.zoom = true
    intent.speed = intent.speed ?? 1.25
    intent.look = intent.look ?? 'vibrant'
  }
  if (has(text, /\b(remove|cut|delete|trim)\b.{0,50}\b(fillers?|filler words?|verbal fillers?|ums?|uhs?|ers?|erm|hmm+|mm+)\b/)) intent.removeFillers = true

  const durationMatch = text.match(/(\d+(?:\.\d+)?)\s*-?\s*(seconds?|secs?|sec|s|minutes?|mins?|min|m)\b/)
  if (durationMatch) {
    const value = parseFloat(durationMatch[1]) * (durationMatch[2].startsWith('m') ? 60 : 1)
    if (value >= 3) intent.targetDuration = value
  } else if (has(text, /\bhalf a minute\b/)) intent.targetDuration = 30
  else if (has(text, /\b(a|one) minute\b/)) intent.targetDuration = 60
  if (has(text, /\b(short|shorter|highlights?|best (parts?|moments?|bits?)|recap|trailer|teaser|summary|summari[sz]e|condense|cut it down)\b/)) intent.highlights = true

  if (has(text, /\b(tiktok|reels?|shorts|stories|(instagram|insta|ig|facebook|fb|snapchat|whatsapp) story|snapchat|vertical|portrait|9\s*[:x/]\s*16)\b/)) intent.aspect = '9:16'
  else if (has(text, /\b(square|1\s*[:x/]\s*1|instagram post|feed post)\b/)) intent.aspect = '1:1'
  else if (has(text, /\b4\s*[:x/]\s*5\b/)) intent.aspect = '4:5'
  else if (has(text, /\b(landscape|horizontal|widescreen|16\s*[:x/]\s*9|youtube video)\b/)) intent.aspect = '16:9'
  if (has(text, /\b(blur(red)? (background|bg|bars|sides)|no crop|don't crop|do not crop|without cropping|fit (the )?(whole|entire|full) (frame|video)|letterbox)\b/)) intent.fit = 'blur'
  else if (has(text, /\b(fill (the )?(frame|screen)|crop (it|to fill)|full ?screen)\b/)) intent.fit = 'crop'

  if (has(text, /\b(stop|disable|turn off)\s+(face|subject) tracking\b|\b(stop|disable|turn off) tracking (the )?(face|faces|subject)\b/)) intent.faceTracking = false
  else if (has(text, /\b(face tracking|track (the )?(face|faces|subject)|follow (the )?(face|faces|subject)|keep (the )?(face|subject) centered)\b/)) intent.faceTracking = true

  if (has(text, /\b(remove|no|without|turn off|hide|delete|disable)\s+(the\s+|all\s+)?(captions?|subtitles?|subs)\b/)) intent.captionsOff = true
  else if (viral || has(text, /\b(captions?|subtitles?|subs|transcri(be|pt|ption)|words on screen|text on screen|karaoke)\b/)) {
    let style: CaptionStyle | undefined
    if (has(text, /\b(karaoke|highlight(ed)?|boxed)\b/)) style = 'highlight'
    else if (has(text, /\b(clean|minimal|simple|subtle|classic|elegant|netflix)\b/)) style = 'clean'
    else if (viral || has(text, /\b(bold|pop|big|yellow|animated|dynamic)\b/)) style = 'bold'
    const translate = has(text, /\btranslat(e|ed|ion)\b.*\benglish\b/)
    const language = LANGUAGES.find((item) => new RegExp(`\\b(in|into|to)\\s+${item.name.toLowerCase()}\\b`).test(text))
    intent.captions = { style, task: translate ? 'translate' : 'transcribe', language: translate ? undefined : language?.code }
    if (!translate && language && has(text, /\btranslat/)) intent.unsupported.push(`translation into ${language.name}`)
  }

  if (has(text, /\b(remove|no|without|hide|delete)\s+(the\s+)?(title|headline|hook|heading|text overlay)\b/)) intent.titleOff = true
  else if (has(text, /\b(title|headline|hook|heading|intro text|text overlay|add (a |some )?text)\b/)) {
    const quoted = prompt.match(/["“”]([^"“”]{2,70})["“”]/)?.[1]
    const afterColon = prompt.match(/\b(?:title|headline|hook|heading|text)\s*[:\-–]\s*(.{2,70})$/i)?.[1]
    intent.title = { text: (quoted ?? afterColon)?.trim() }
  }

  if (has(text, /\b(black and white|black & white|b&w|b\/w|monochrome|grayscale|greyscale|noir)\b/)) intent.look = 'mono'
  else if (has(text, /\b(vintage|retro|old[- ]school|film grain|80s|90s|nostalgic|faded)\b/)) intent.look = 'vintage'
  else if (has(text, /\b(cinematic|film look|movie|filmic|hollywood|teal and orange|cinema|colou?r grade)\b/)) intent.look = 'cinematic'
  else if (has(text, /\b(moody|dramatic|gloomy)\b/) || (has(text, /\bdark\b/) && !has(text, /\b(too dark|is dark|it's dark|looks dark)\b/))) intent.look = 'moody'
  else if (has(text, /\b(warm(er)?|golden|sunset|cozy|summer)\b/)) intent.look = 'warm'
  else if (has(text, /\b(cool(er)? (tone|look|colou?rs?)|cold|icy|blue tone|winter)\b/)) intent.look = 'cool'
  else if (has(text, /\b(vibrant|colou?rful|saturated|vivid|pop(ping)? colou?rs?)\b/)) intent.look = 'vibrant'
  else if (has(text, /\b(no filter|remove (the )?(filter|grade|look)|natural colou?rs?|original colou?rs?|reset (the )?colou?rs?)\b/)) intent.look = 'original'
  else if (viral || has(text, /\b(enhance|improve (the )?(quality|look|colou?rs?|lighting)|better quality|fix (the )?(lighting|colou?rs?)|brighten|brighter|too dark|is dark|colou?r correct(ion)?|look better|hdr)\b/)) intent.look = 'enhance'

  if (has(text, /\b(no|remove|without|stop|turn off|disable)\s+(the\s+)?(zooms?|punch[- ]?ins?|zooming)\b/)) intent.zoom = false
  else if (viral || has(text, /\b(zoom(s|ing)?|punch[- ]?ins?|ken burns|camera motion)\b/)) intent.zoom = true


  const speedMatch = text.match(/\b(0?\.\d+|\d(?:\.\d+)?)\s*x\b/)
  if (speedMatch && parseFloat(speedMatch[1]) >= 0.5 && parseFloat(speedMatch[1]) <= 3) intent.speed = parseFloat(speedMatch[1])
  else if (has(text, /\b(speed (it )?up|faster|quicker)\b/)) intent.speed = 1.25
  else if (has(text, /\b(slow (it )?down|slower|slow[- ]?mo(tion)?)\b/)) intent.speed = 0.75
  else if (has(text, /\b(normal|original|regular|real) ?(speed|time)\b/)) intent.speed = 1

  if (has(text, /\b(unmute|turn (the )?(sound|audio) (back )?on|restore (the )?(audio|sound))\b/)) intent.unmute = true
  else if (has(text, /\b(mute|no (audio|sound)|remove (the )?(audio|sound)|without (audio|sound)|make it silent)\b/)) intent.mute = true
  if (has(text, /\b(louder|boost (the )?(audio|volume|sound)|increase (the )?volume|turn (it )?up|volume up)\b/)) intent.volume = 1.5
  else if (has(text, /\b(quieter|lower (the )?volume|turn (it )?down|reduce (the )?volume|volume down|softer)\b/)) intent.volume = 0.6
  const distortionWithAudio = has(text, /\b(distort(?:ion|ions|ed)|clipp(?:ing|ed)|crackl(?:e|ing)|static)\b/) && has(text, /\b(audio|sound|voice|speech)\b/)
  if (distortionWithAudio || has(text, /\b(clean (up )?(the )?(audio|voice|sound)|clean (up )?(the )?(background )?noise|enhance (the )?(audio|voice|sound)|(remove|reduce) (the )?(background )?noise|denoise|clearer (audio|voice)|studio sound|better audio|improve (the )?(audio|sound))\b/)) {
    intent.enhanceAudio = true
    intent.normalize = true
  }
  if (has(text, /\b(normali[sz]e|level (the )?audio|balance (the )?audio|even out|consistent volume|fix (the )?audio)\b/)) intent.normalize = true

  for (const [pattern, label] of UNSUPPORTED) if (has(text, pattern)) intent.unsupported.push(label)
  return intent
}

export function isEmptyIntent(intent: Intent) {
  return Object.entries(intent).every(([key, value]) => (key === 'unsupported' ? (value as string[]).length === 0 : value === undefined))
}
