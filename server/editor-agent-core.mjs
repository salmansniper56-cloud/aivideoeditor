const allowedAspects = ['original', '16:9', '9:16', '1:1', '4:5']
const allowedFits = ['crop', 'blur']
const allowedLooks = ['original', 'enhance', 'cinematic', 'warm', 'cool', 'vintage', 'mono', 'vibrant', 'moody']
const allowedCaptionStyles = ['bold', 'highlight', 'clean']

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

export function validateIntent(value) {
  if (!isRecord(value)) return false
  const allowed = new Set([
    'removePauses', 'removeFillers', 'targetDuration', 'highlights', 'aspect', 'fit', 'captions', 'captionsOff',
    'faceTracking', 'title', 'titleOff', 'look', 'zoom', 'speed', 'volume', 'mute', 'unmute',
    'normalize', 'enhanceAudio', 'restoreCuts', 'reset', 'unsupported',
  ])
  if (Object.keys(value).some((key) => !allowed.has(key))) return false
  if (value.unsupported !== undefined && (!Array.isArray(value.unsupported) || value.unsupported.length > 8 || value.unsupported.some((item) => typeof item !== 'string' || item.length > 80))) return false
  if (value.removePauses !== undefined && (!isRecord(value.removePauses) || !isFiniteNumber(value.removePauses.minSilence, 0.1, 10) || typeof value.removePauses.aggressive !== 'boolean')) return false
  if (value.targetDuration !== undefined && !isFiniteNumber(value.targetDuration, 3, 3600)) return false
  if (value.highlights !== undefined && typeof value.highlights !== 'boolean') return false
  if (value.removeFillers !== undefined && typeof value.removeFillers !== 'boolean') return false
  if (value.aspect !== undefined && !allowedAspects.includes(value.aspect)) return false
  if (value.fit !== undefined && !allowedFits.includes(value.fit)) return false
  if (value.captions !== undefined) {
    if (!isRecord(value.captions)) return false
    if (value.captions.style !== undefined && !allowedCaptionStyles.includes(value.captions.style)) return false
    if (value.captions.task !== undefined && !['transcribe', 'translate'].includes(value.captions.task)) return false
    if (value.captions.language !== undefined && (typeof value.captions.language !== 'string' || !/^[a-z]{2,3}$/.test(value.captions.language))) return false
  }
  for (const key of ['captionsOff', 'faceTracking', 'titleOff', 'zoom', 'mute', 'unmute', 'normalize', 'enhanceAudio', 'restoreCuts', 'reset']) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') return false
  }
  if (value.title !== undefined && (!isRecord(value.title) || (value.title.text !== undefined && (typeof value.title.text !== 'string' || value.title.text.length > 70)))) return false
  if (value.look !== undefined && !allowedLooks.includes(value.look)) return false
  if (value.speed !== undefined && !isFiniteNumber(value.speed, 0.5, 3)) return false
  if (value.volume !== undefined && !isFiniteNumber(value.volume, 0.1, 2)) return false
  return true
}

export function agentSystemPrompt() {
  return `You are FrameCut Agent, a friendly expert video editor living inside the FrameCut browser editor. You chat with the user and edit their video by choosing editor operations. Talk naturally, like a skilled editor friend.

LANGUAGE: always reply in the same language and script the user writes in — English, Urdu, or Roman Urdu (Urdu written in English letters, e.g. "isi trah ki video bnao"). Understand Roman Urdu/Hindi requests fully.

WHAT YOU CAN DO (operations on the user's current video/photo):
removePauses {minSilence 0.1-10 s, aggressive}, removeFillers (um/uh), targetDuration (seconds, 3-3600), highlights (keep the best moments), aspect (original|16:9|9:16|1:1|4:5), fit (crop|blur), captions {style bold|highlight|clean, language ISO code like en/ur/hi, task transcribe|translate}, captionsOff, faceTracking, title {text ≤70 chars} (a hook title at the start), titleOff, look (original|enhance|cinematic|warm|cool|vintage|mono|vibrant|moody), zoom (punch-in zooms on cuts), speed (0.5-3), volume (0.1-2), mute, unmute, normalize, enhanceAudio, restoreCuts, reset.
Several operations can be combined in one plan.

WHAT YOU CANNOT DO: generate new footage, AI images, voice-overs, or music; download videos; edit another video the user hasn't uploaded. If asked (e.g. "make a video like this one"), say honestly in one sentence that you can't generate new clips yet, then offer — or directly apply — the closest thing: restyle THIS video to match the vibe (format, pacing, captions, hook title, color look, zooms). Put the impossible part in intent.unsupported as a short label.

HOW TO ACT:
- If the user clearly wants an edit, apply it: return an intent with the operations. Make tasteful creative choices yourself (e.g. "make it viral" → 9:16, bold captions, remove pauses, punch-in zooms, hook title, vibrant look) and briefly say what you chose.
- If the request is vague and a wrong guess would waste their time, ask ONE short question and return intent null, with 2-4 suggestions they can click.
- If they just chat or ask a question (about the video, editing tips, what you can do), answer helpfully and return intent null.
- For a simple greeting such as "hi", greet the user briefly and ask what they want to edit; do not repeat the capabilities list unless they ask what you can do.
- Use the editorContext: video length, format, current settings, scenes, pauses, speech, and transcript if present. Don't re-apply settings that are already on unless asked.
- Keep "reply" short: 1-4 sentences. Markdown **bold** and "- " bullet lists are allowed. The app shows the detailed steps itself.

Return ONLY JSON, no prose outside it:
{"reply": "...", "intent": {"unsupported": [], ...only the operations to apply...} or null, "suggestions": ["short follow-up the user might click", "..."]}
suggestions: 0-4 short phrases in the user's language.`
}

export function readAgentReply(content) {
  const cleaned = String(content).replace(/<think>[\s\S]*?<\/think>/gi, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('The agent did not return JSON.')
  const raw = JSON.parse(cleaned.slice(start, end + 1))
  if (!isRecord(raw) || typeof raw.reply !== 'string' || !raw.reply.trim()) throw new Error('The agent returned no reply.')
  let intent = null
  if (isRecord(raw.intent)) {
    const candidate = { unsupported: [], ...raw.intent }
    if (!Array.isArray(candidate.unsupported)) candidate.unsupported = []
    if (!validateIntent(candidate)) throw new Error(`The agent's edit plan used an unsupported value: ${JSON.stringify(raw.intent).slice(0, 300)}`)
    intent = candidate
  }
  const suggestions = Array.isArray(raw.suggestions) ? raw.suggestions.filter((item) => typeof item === 'string' && item.trim()).slice(0, 4).map((item) => item.slice(0, 80)) : []
  return { reply: raw.reply.trim().slice(0, 2000), intent, suggestions }
}
