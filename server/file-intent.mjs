// Detects which file types the user asked for (English + Roman Urdu) and converts a Markdown answer
// into the content format the browser file builder expects, so a requested file is always delivered.

const TYPES = [
  { ext: 'pdf', re: /\bpdfs?\b/i },
  { ext: 'docx', re: /\b(docx?|word\s*(file|doc|document)?|ms\s*word)\b/i },
  { ext: 'xlsx', re: /\b(xlsx|excel|spread\s*sheets?|sheet\s*file)\b/i },
  { ext: 'pptx', re: /\b(pptx?|power\s*point|presentation|slides?|slide\s*deck|deck)\b/i },
  { ext: 'csv', re: /\bcsv\b/i },
]
const MAKE = /\b(bana|banao|banado|bana\s*do|bna|bnao|bnado|bna\s*do|banaen|banayein|chahiye|chaiye|de\s*do|dedo|generate|create|make|build|prepare|export|convert|download|likh\s*do|tayyar)\b/i

export function detectFileIntent(text) {
  const t = String(text ?? '')
  if (!t.trim()) return { exts: [], zip: false }
  const exts = TYPES.filter((x) => x.re.test(t)).map((x) => x.ext)
  const zip = /\bzip\b/i.test(t)
  // "slides" alone in a question about something else is not a file request: require a "make" verb.
  if (!exts.length || !MAKE.test(t) && !/\bfile\b/i.test(t)) return { exts: [], zip }
  return { exts: [...new Set(exts)], zip }
}

export function suggestName(text, md) {
  const h = String(md ?? '').match(/^#\s+(.+)$/m)?.[1]
  const base = (h || String(text ?? '')).replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\b(pdf|docx?|word|excel|xlsx|pptx?|power\s*point|presentation|slides?|csv|zip|file|bana|banao|banado|bna|bnao|bnado|do|de|dedo|ek|par|ki|ka|ke|mein|me|aur|make|create|a|an|the|on|about|for|of|please|plz)\b/gi, ' ')
    .trim().split(/\s+/).filter(Boolean).slice(0, 5)
  return (base.length ? base.map((w) => w[0].toUpperCase() + w.slice(1)).join('_') : 'SalmanAI_File').slice(0, 60)
}

const strip = (s) => s.replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim()

function tables(md) {
  const out = []
  const lines = md.split('\n')
  let heading = ''
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^#{1,6}\s+(.+)$/)
    if (h) heading = strip(h[1])
    if (/^\|.*\|\s*$/.test(lines[i])) {
      const rows = []
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) {
        const r = lines[i++]
        if (!(/^\|?[\s:|-]+\|?\s*$/.test(r) && r.includes('-'))) rows.push(r.trim().replace(/^\||\|$/g, '').split('|').map((c) => strip(c)))
      }
      out.push({ name: heading || `Table ${out.length + 1}`, rows })
    }
  }
  return out
}
const csvCell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

export function toCsv(md) {
  const ts = tables(md)
  if (ts.length) {
    const used = new Set()
    return ts.map((t, i) => {
      let name = t.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 28) || `Sheet${i + 1}`
      while (used.has(name)) name += '_'
      used.add(name)
      return `## Sheet: ${name}\n${t.rows.map((r) => r.map(csvCell).join(',')).join('\n')}`
    }).join('\n')
  }
  const items = md.split('\n').filter((l) => /^\s*([-*+]|\d+[.)])\s+/.test(l)).map((l) => strip(l.replace(/^\s*([-*+]|\d+[.)])\s+/, '')))
  return ['Item', ...items].map(csvCell).join('\n')
}

export function toSlides(md, title) {
  const slides = []
  let cur = null
  const push = () => { if (cur && (cur.title || cur.bullets.length)) slides.push(cur) }
  for (const raw of md.split('\n')) {
    const l = raw.trim()
    if (!l || /^(-{3,}|\*{3,})$/.test(l)) continue
    const h = l.match(/^(#{1,6})\s+(.+)$/)
    if (h && h[1].length <= 3) { push(); cur = { title: strip(h[2]), bullets: [] }; continue }
    if (!cur) cur = { title: title.replace(/_/g, ' '), bullets: [] }
    if (/^\|/.test(l)) {
      if (/^\|?[\s:|-]+\|?$/.test(l)) continue
      const cells = l.replace(/^\||\|$/g, '').split('|').map(strip).filter(Boolean)
      if (cells.length) cur.bullets.push(cells.length > 1 ? `${cells[0]} — ${cells.slice(1).join(', ')}` : cells[0])
    } else cur.bullets.push(strip(l.replace(/^\s*([-*+>]|\d+[.)])\s+/, '').replace(/^#+\s*/, '')))
  }
  push()
  // Keep slides readable: max 6 bullets, split the rest onto continuation slides.
  const out = []
  for (const s of slides) {
    const b = s.bullets.filter((x) => x && !/^(source|sources):/i.test(x)).map((x) => (x.length > 140 ? x.slice(0, 137) + '…' : x))
    if (!b.length) { out.push(s); continue }
    for (let i = 0; i < b.length; i += 6) out.push({ title: i ? `${s.title} (cont.)` : s.title, bullets: b.slice(i, i + 6) })
  }
  if (out.length && out[0].bullets.length > 2) out.unshift({ title: out[0].title || title, bullets: [] })
  return out.map((s) => `# ${s.title}\n${s.bullets.map((x) => `- ${x}`).join('\n')}`).join('\n---\n')
}

export function convertFor(ext, md, name) {
  if (ext === 'xlsx' || ext === 'csv') return toCsv(md)
  if (ext === 'pptx') return toSlides(md, name)
  return md
}
