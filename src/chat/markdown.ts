// Small, safe Markdown -> HTML renderer (input is escaped first).
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function inline(s: string): string {
  let out = esc(s)
  const codes: string[] = []
  out = out.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000` })
  out = out
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`)
}

export function markdownToHtml(src: string): string {
  const lines = src.replace(/\r/g, '').split('\n')
  const html: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (h) { html.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue }
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { html.push('<hr/>'); i++; continue }
    if (/^>\s?/.test(line)) {
      const q: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''))
      html.push(`<blockquote>${markdownToHtml(q.join('\n'))}</blockquote>`); continue
    }
    if (/^\|.*\|\s*$/.test(line) && /^\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
      const head = cells(line); i += 2
      const rows: string[][] = []
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]))
      html.push(`<div class="sa-table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`)
      continue
    }
    const listRe = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
    if (listRe.test(line)) {
      const ordered = /\d/.test(line.match(listRe)![2])
      const items: string[] = []
      while (i < lines.length && (listRe.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const m = lines[i].match(listRe)
        if (m && m[1].length < 2) items.push(m[3])
        else items[items.length - 1] += '\n' + lines[i].trim().replace(/^([-*+]|\d+[.)])\s+/, '• ')
        i++
      }
      const tag = ordered ? 'ol' : 'ul'
      html.push(`<${tag}>${items.map((it) => `<li>${it.split('\n').map(inline).join('<br/>')}</li>`).join('')}</${tag}>`)
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|>|\s*([-*+]|\d+[.)])\s|\|)/.test(lines[i])) para.push(lines[i++])
    if (!para.length) para.push(lines[i++])
    html.push(`<p>${para.map(inline).join('<br/>')}</p>`)
  }
  return html.join('')
}

export type Segment = { kind: 'md'; text: string } | { kind: 'code'; lang: string; code: string; closed: boolean }

/** Splits a message into Markdown and fenced-code segments (handles an unclosed fence while streaming). */
export function splitSegments(src: string): Segment[] {
  const out: Segment[] = []
  const re = /```([^\n`]*)\n([\s\S]*?)(\n```|$)/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    if (m.index > last) out.push({ kind: 'md', text: src.slice(last, m.index) })
    const info = m[1].trim()
    const lang = /^file[:=]/i.test(info) ? info : (info.split(/\s/)[0] ?? '').toLowerCase()
    out.push({ kind: 'code', lang, code: m[2].replace(/\n$/, ''), closed: m[3] !== '' })
    last = re.lastIndex
    if (m[0].length === 0) break
  }
  if (last < src.length) out.push({ kind: 'md', text: src.slice(last) })
  return out
}
