// Turns a ```file:NAME.EXT block written by the model into a real downloadable file, in the browser.
// .docx / .pdf  <- Markdown          .pptx <- Markdown slides separated by a line '---'
// .xlsx / .csv  <- CSV ('## Sheet: Name' lines start extra sheets)    anything else <- raw text

export type FileKind = 'docx' | 'pdf' | 'pptx' | 'xlsx' | 'html' | 'svg' | 'md' | 'code'

export function fileNameOf(lang: string): string | null {
  const m = lang.match(/^file[:=]\s*(.+)$/i)
  return m ? m[1].trim().replace(/[\\/:*?"<>|]+/g, '-').slice(0, 120) : null
}

export function kindOf(name: string): FileKind {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'docx' || ext === 'doc') return 'docx'
  if (ext === 'pdf') return 'pdf'
  if (ext === 'pptx' || ext === 'ppt') return 'pptx'
  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv') return 'xlsx'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'svg') return 'svg'
  if (ext === 'md' || ext === 'markdown' || ext === 'txt') return 'md'
  return 'code'
}

export const KIND_LABEL: Record<FileKind, string> = { docx: 'Word document', pdf: 'PDF', pptx: 'PowerPoint', xlsx: 'Spreadsheet', html: 'Web page', svg: 'SVG image', md: 'Text document', code: 'Code' }

/* ---------- Markdown blocks ---------- */
export type Run = { text: string; bold?: boolean; italic?: boolean; code?: boolean }
export type Block =
  | { t: 'h'; level: number; text: string }
  | { t: 'p'; text: string }
  | { t: 'ul' | 'ol'; items: string[] }
  | { t: 'table'; rows: string[][] }
  | { t: 'code'; text: string }
  | { t: 'quote'; text: string }
  | { t: 'hr' }

export function parseBlocks(md: string): Block[] {
  const lines = md.replace(/\r/g, '').split('\n')
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const l = lines[i]
    if (!l.trim()) { i++; continue }
    if (/^```/.test(l)) { const buf: string[] = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; out.push({ t: 'code', text: buf.join('\n') }); continue }
    const h = l.match(/^(#{1,6})\s+(.*)$/); if (h) { out.push({ t: 'h', level: h[1].length, text: h[2].trim() }); i++; continue }
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) { out.push({ t: 'hr' }); i++; continue }
    if (/^>\s?/.test(l)) { const q: string[] = []; while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, '')); out.push({ t: 'quote', text: q.join(' ') }); continue }
    if (/^\|.*\|\s*$/.test(l)) {
      const rows: string[][] = []
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) { const r = lines[i++]; if (/^\|?[\s:|-]+\|?\s*$/.test(r) && r.includes('-')) continue; rows.push(r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())) }
      out.push({ t: 'table', rows }); continue
    }
    const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/
    if (li.test(l)) {
      const ordered = /\d/.test(l.match(li)![1]); const items: string[] = []
      while (i < lines.length && li.test(lines[i])) items.push(lines[i++].match(li)![2])
      out.push({ t: ordered ? 'ol' : 'ul', items }); continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|>|```|\|)/.test(lines[i]) && !li.test(lines[i])) para.push(lines[i++].trim())
    if (!para.length) para.push(lines[i++])
    out.push({ t: 'p', text: para.join(' ') })
  }
  return out
}

export function parseRuns(text: string): Run[] {
  const runs: Run[] = []
  const re = /(\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|`([^`]+)`|\[([^\]]+)\]\([^)]+\))/g
  let last = 0; let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index) })
    if (m[2]) runs.push({ text: m[2], bold: true })
    else if (m[3]) runs.push({ text: m[3], italic: true })
    else if (m[4]) runs.push({ text: m[4], code: true })
    else if (m[5]) runs.push({ text: m[5] })
    last = re.lastIndex
  }
  if (last < text.length) runs.push({ text: text.slice(last) })
  return runs.length ? runs : [{ text }]
}
const plain = (t: string) => parseRuns(t).map((r) => r.text).join('')

/* ---------- CSV / sheets ---------- */
export function parseSheets(src: string): { name: string; rows: (string | number)[][] }[] {
  const sheets: { name: string; lines: string[] }[] = [{ name: 'Sheet1', lines: [] }]
  for (const line of src.replace(/\r/g, '').split('\n')) {
    const s = line.match(/^#+\s*Sheet:\s*(.+)$/i)
    if (s) { if (sheets.length === 1 && !sheets[0].lines.some((x) => x.trim())) sheets[0].name = s[1].trim().slice(0, 31); else sheets.push({ name: s[1].trim().slice(0, 31), lines: [] }); continue }
    sheets[sheets.length - 1].lines.push(line)
  }
  return sheets.filter((s) => s.lines.some((x) => x.trim())).map((s) => ({ name: s.name, rows: s.lines.filter((x) => x.trim()).map(parseCsvLine).map((r) => r.map(toCell)) }))
}
function parseCsvLine(line: string): string[] {
  const sep = line.includes('\t') && !line.includes(',') ? '\t' : line.trim().startsWith('|') ? '|' : ','
  if (sep === '|') return line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
  const out: string[] = []; let cur = ''; let q = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++ } else if (c === '"') q = false; else cur += c }
    else if (c === '"') q = true
    else if (c === sep) { out.push(cur); cur = '' }
    else cur += c
  }
  out.push(cur)
  return out.map((c) => c.trim())
}
function toCell(v: string): string | number {
  const n = v.replace(/,/g, '')
  return /^-?\d+(\.\d+)?$/.test(n) && n.length < 16 ? Number(n) : v
}

/* ---------- Builders ---------- */
async function buildDocx(md: string, title: string): Promise<Blob> {
  const d = await import('docx')
  const runs = (t: string, extra: { bold?: boolean; size?: number; color?: string } = {}) => parseRuns(t).map((r) => new d.TextRun({ text: r.text, bold: r.bold || extra.bold, italics: r.italic, font: r.code ? 'Consolas' : undefined, size: extra.size, color: extra.color }))
  const HL = [d.HeadingLevel.HEADING_1, d.HeadingLevel.HEADING_2, d.HeadingLevel.HEADING_3, d.HeadingLevel.HEADING_4, d.HeadingLevel.HEADING_5, d.HeadingLevel.HEADING_6]
  const children: (InstanceType<typeof d.Paragraph> | InstanceType<typeof d.Table>)[] = []
  for (const b of parseBlocks(md)) {
    if (b.t === 'h') children.push(new d.Paragraph({ heading: HL[b.level - 1], children: runs(b.text), spacing: { before: 240, after: 120 } }))
    else if (b.t === 'p') children.push(new d.Paragraph({ children: runs(b.text), spacing: { after: 160 } }))
    else if (b.t === 'quote') children.push(new d.Paragraph({ children: runs(b.text, { color: '555555' }), indent: { left: 480 }, spacing: { after: 160 } }))
    else if (b.t === 'ul') b.items.forEach((it) => children.push(new d.Paragraph({ children: runs(it), bullet: { level: 0 } })))
    else if (b.t === 'ol') b.items.forEach((it) => children.push(new d.Paragraph({ children: runs(it), numbering: { reference: 'num', level: 0 } })))
    else if (b.t === 'code') b.text.split('\n').forEach((ln) => children.push(new d.Paragraph({ children: [new d.TextRun({ text: ln || ' ', font: 'Consolas', size: 19 })], shading: { type: d.ShadingType.CLEAR, fill: 'F3F3F3', color: 'auto' } })))
    else if (b.t === 'hr') children.push(new d.Paragraph({ border: { bottom: { style: d.BorderStyle.SINGLE, size: 6, color: 'CCCCCC', space: 1 } } }))
    else if (b.t === 'table' && b.rows.length) {
      const cols = Math.max(...b.rows.map((r) => r.length))
      children.push(new d.Table({
        width: { size: 100, type: d.WidthType.PERCENTAGE },
        rows: b.rows.map((r, ri) => new d.TableRow({ tableHeader: ri === 0, children: Array.from({ length: cols }, (_, ci) => new d.TableCell({ shading: ri === 0 ? { type: d.ShadingType.CLEAR, fill: 'EDE9FE', color: 'auto' } : undefined, children: [new d.Paragraph({ children: runs(r[ci] ?? '', { bold: ri === 0 }) })] })) })),
      }))
      children.push(new d.Paragraph({ text: '' }))
    }
  }
  const doc = new d.Document({
    title,
    creator: 'SalmanAI',
    styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
    numbering: { config: [{ reference: 'num', levels: [{ level: 0, format: d.LevelFormat.DECIMAL, text: '%1.', alignment: d.AlignmentType.START, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] }] },
    sections: [{ children }],
  })
  return d.Packer.toBlob(doc)
}

async function buildPdf(md: string, title: string): Promise<Blob> {
  type PdfMake = { addVirtualFileSystem?: (v: unknown) => void; createPdf: (d: unknown) => { getBlob: () => Promise<Blob> } }
  const pdfMake = (await import('pdfmake/build/pdfmake')).default as unknown as PdfMake
  const vfs = ((await import('pdfmake/build/vfs_fonts')) as unknown as { default: unknown }).default
  pdfMake.addVirtualFileSystem?.(vfs)
  const txt = (t: string) => parseRuns(t).map((r) => ({ text: r.text, bold: r.bold, italics: r.italic, background: r.code ? '#f1f1f1' : undefined }))
  const content: unknown[] = []
  for (const b of parseBlocks(md)) {
    if (b.t === 'h') content.push({ text: plain(b.text), style: `h${Math.min(b.level, 3)}` })
    else if (b.t === 'p') content.push({ text: txt(b.text), margin: [0, 0, 0, 8] })
    else if (b.t === 'quote') content.push({ text: txt(b.text), italics: true, color: '#555', margin: [14, 0, 0, 8] })
    else if (b.t === 'ul') content.push({ ul: b.items.map(txt), margin: [0, 0, 0, 8] })
    else if (b.t === 'ol') content.push({ ol: b.items.map(txt), margin: [0, 0, 0, 8] })
    else if (b.t === 'code') content.push({ text: b.text, fontSize: 9, background: '#f4f4f4', margin: [0, 0, 0, 8], preserveLeadingSpaces: true })
    else if (b.t === 'hr') content.push({ canvas: [{ type: 'line', x1: 0, y1: 4, x2: 515, y2: 4, lineWidth: 0.5, lineColor: '#cccccc' }], margin: [0, 4, 0, 10] })
    else if (b.t === 'table' && b.rows.length) {
      const cols = Math.max(...b.rows.map((r) => r.length))
      content.push({ table: { headerRows: 1, widths: Array(cols).fill('*'), body: b.rows.map((r, ri) => Array.from({ length: cols }, (_, ci) => ({ text: txt(r[ci] ?? ''), bold: ri === 0, fillColor: ri === 0 ? '#ede9fe' : undefined }))) }, layout: 'lightHorizontalLines', margin: [0, 0, 0, 10] })
    }
  }
  const def = {
    info: { title, creator: 'SalmanAI' },
    pageSize: 'A4', pageMargins: [48, 56, 48, 56],
    content,
    defaultStyle: { fontSize: 11, lineHeight: 1.3 },
    styles: { h1: { fontSize: 22, bold: true, color: '#4c1d95', margin: [0, 4, 0, 10] }, h2: { fontSize: 16, bold: true, color: '#5b21b6', margin: [0, 12, 0, 6] }, h3: { fontSize: 13, bold: true, margin: [0, 10, 0, 4] } },
    footer: (page: number, pages: number) => ({ text: `${page} / ${pages}`, alignment: 'center', fontSize: 8, color: '#999', margin: [0, 16, 0, 0] }),
  }
  return pdfMake.createPdf(def).getBlob()
}

export type Slide = { title: string; bullets: string[]; notes: string[] }
export function parseSlides(md: string): Slide[] {
  return md.replace(/\r/g, '').split(/\n-{3,}\s*\n/).map((chunk) => {
    const lines = chunk.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim())
    const ti = lines.findIndex((l) => /^#{1,3}\s/.test(l))
    const title = ti >= 0 ? plain(lines[ti].replace(/^#+\s*/, '')) : plain(lines[0] ?? '')
    const rest = lines.filter((_, i) => i !== (ti >= 0 ? ti : 0))
    const bullets: string[] = []; const notes: string[] = []
    for (const l of rest) {
      if (/^notes?:/i.test(l)) notes.push(l.replace(/^notes?:\s*/i, ''))
      else bullets.push(plain(l.replace(/^\s*([-*+]|\d+[.)])\s+/, '').replace(/^#+\s*/, '')))
    }
    return { title, bullets, notes }
  }).filter((s) => s.title || s.bullets.length)
}

async function buildPptx(md: string, title: string): Promise<Blob> {
  const PptxGenJS = (await import('pptxgenjs')).default
  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE'
  pptx.title = title
  const slides = parseSlides(md)
  slides.forEach((s, i) => {
    const slide = pptx.addSlide()
    if (i === 0) {
      slide.background = { color: '1E1B4B' }
      slide.addShape('rect', { x: 0.6, y: 2.2, w: 0.12, h: 2.2, fill: { color: 'A78BFA' }, line: { color: 'A78BFA' } })
      slide.addText(s.title, { x: 0.95, y: 2.0, w: 11.5, h: 1.6, fontSize: 40, bold: true, color: 'FFFFFF', fontFace: 'Calibri' })
      if (s.bullets.length) slide.addText(s.bullets.join('\n'), { x: 0.95, y: 3.6, w: 11.5, h: 1.2, fontSize: 18, color: 'C4B5FD', fontFace: 'Calibri' })
    } else {
      slide.background = { color: 'FFFFFF' }
      slide.addShape('rect', { x: 0, y: 0, w: 13.33, h: 0.12, fill: { color: '7C3AED' }, line: { color: '7C3AED' } })
      slide.addText(s.title, { x: 0.6, y: 0.4, w: 12.1, h: 1.0, fontSize: 30, bold: true, color: '1E1B4B', fontFace: 'Calibri' })
      if (s.bullets.length) slide.addText(s.bullets.map((b) => ({ text: b, options: { bullet: { code: '25CF' }, paraSpaceAfter: 10 } })), { x: 0.7, y: 1.6, w: 11.9, h: 5.3, fontSize: 20, color: '333333', fontFace: 'Calibri', valign: 'top' })
      slide.addText(`${i + 1}`, { x: 12.3, y: 6.95, w: 0.7, h: 0.4, fontSize: 11, color: '999999', align: 'right' })
    }
    if (s.notes.length) slide.addNotes(s.notes.join('\n'))
  })
  return (await pptx.write({ outputType: 'blob' })) as Blob
}

async function buildXlsx(src: string, name: string): Promise<Blob> {
  const sheets = parseSheets(src)
  if (name.toLowerCase().endsWith('.csv')) return new Blob([src], { type: 'text/csv' })
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  for (const s of sheets.length ? sheets : [{ name: 'Sheet1', rows: [] }]) {
    const ws = XLSX.utils.aoa_to_sheet(s.rows)
    ws['!cols'] = (s.rows[0] ?? []).map((_, ci) => ({ wch: Math.min(48, Math.max(8, ...s.rows.map((r) => String(r[ci] ?? '').length + 2))) }))
    XLSX.utils.book_append_sheet(wb, ws, s.name || 'Sheet1')
  }
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer
  return new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

const MIME: Record<string, string> = { html: 'text/html', htm: 'text/html', svg: 'image/svg+xml', json: 'application/json', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv', js: 'text/javascript', ts: 'text/plain', py: 'text/x-python', css: 'text/css' }

// PDF/PowerPoint fonts have no emoji glyphs (they print as boxes), so drop them there.
const noEmoji = (t: string) => t.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\uFE0F\u200D]/gu, '').replace(/[ \t]{2,}/g, ' ')

export async function buildFile(name: string, content: string): Promise<Blob> {
  const kind = kindOf(name)
  if (kind === 'pdf' || kind === 'pptx') content = noEmoji(content)
  const base = name.replace(/\.[^.]+$/, '')
  if (kind === 'docx') return buildDocx(content, base)
  if (kind === 'pdf') return buildPdf(content, base)
  if (kind === 'pptx') return buildPptx(content, base)
  if (kind === 'xlsx') return buildXlsx(content, name)
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return new Blob([content], { type: MIME[ext] ?? 'text/plain' })
}

export async function downloadFile(name: string, content: string) {
  const blob = await buildFile(name, content)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export async function downloadZip(zipName: string, files: { name: string; content: string }[]) {
  const { zipSync } = await import('fflate')
  const entries: Record<string, Uint8Array> = {}
  for (const f of files) {
    let n = f.name; let k = 2
    while (entries[n]) n = f.name.replace(/(\.[^.]+)?$/, `_${k++}$1`)
    entries[n] = new Uint8Array(await (await buildFile(f.name, f.content)).arrayBuffer())
  }
  const blob = new Blob([zipSync(entries, { level: 6 })], { type: 'application/zip' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = zipName.endsWith('.zip') ? zipName : `${zipName}.zip`; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
