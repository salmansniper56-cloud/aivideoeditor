// Desktop mode: the chat agent works directly in one folder the user picked on their own PC.
// Enabled when LOCAL_WORKSPACE is set (the SalmanAI Desktop app sets it). Every path is confined to that folder.
import { spawn } from 'node:child_process'
import { existsSync, createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const localRoot = () => {
  const dir = process.env.LOCAL_WORKSPACE?.trim()
  return dir ? path.resolve(dir) : ''
}
export const localMode = () => Boolean(localRoot())

const isWin = process.platform === 'win32'
// Prefer Git Bash on Windows (the model writes bash best); fall back to PowerShell.
const GIT_BASH = ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe', process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe') : ''].find((p) => p && existsSync(p))
export const shellName = () => (isWin ? (GIT_BASH ? 'bash (Git Bash on Windows)' : 'PowerShell') : 'bash')

/** Resolves a user/model path inside the workspace; refuses anything outside it (including via symlinks). */
async function inside(candidate = '.') {
  const root = localRoot()
  const raw = String(candidate ?? '.')
  const resolved = path.resolve(root, path.isAbsolute(raw) && raw.toLowerCase().startsWith(root.toLowerCase()) ? path.relative(root, raw) : raw.replace(/^[/\\]+/, ''))
  const rel = path.relative(root, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Path is outside the workspace folder: ${raw}`)
  // If it already exists, also check its real location (symlinks/junctions).
  const real = await realpath(resolved).catch(() => null)
  if (real) {
    const realRoot = await realpath(root)
    const rr = path.relative(realRoot, real)
    if (rr.startsWith('..') || path.isAbsolute(rr)) throw new Error(`Path points outside the workspace folder: ${raw}`)
  }
  return resolved
}

function runCommand(command, signal) {
  return new Promise((resolve) => {
    const root = localRoot()
    const [file, args] = isWin
      ? (GIT_BASH ? [GIT_BASH, ['-lc', command]] : ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command]])
      : ['bash', ['-lc', command]]
    const child = spawn(file, args, { cwd: root, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    let output = ''
    const add = (d) => { output += d; if (output.length > 80_000) output = output.slice(-80_000) }
    child.stdout.on('data', add); child.stderr.on('data', add)
    const timer = setTimeout(() => child.kill(), Number(process.env.LOCAL_COMMAND_TIMEOUT_MS || 900_000))
    const onAbort = () => child.kill()
    signal?.addEventListener('abort', onAbort, { once: true })
    child.on('close', (code) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve({ code, output: output.trim() || '(no output)' }) })
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 1, output: e.message }) })
  })
}

const SKIP = new Set(['node_modules', '.git', '__pycache__', 'venv', '.venv', '.cache', 'site-packages', 'dist-packages', '.next', '.idea', '.vscode'])
async function listFiles() {
  const root = localRoot(); const out = []
  const walk = async (dir, rel = '', depth = 0) => {
    if (depth > 6 || out.length >= 3000) return
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory() && (SKIP.has(e.name) || e.name.startsWith('.'))) continue
      const r = rel ? `${rel}/${e.name}` : e.name
      const abs = path.join(dir, e.name)
      if (e.isDirectory()) await walk(abs, r, depth + 1)
      else if (e.isFile()) { const s = await stat(abs).catch(() => null); if (s) out.push({ path: r, bytes: s.size, mtime: s.mtimeMs }) }
    }
  }
  await walk(root)
  return out.sort((a, b) => b.mtime - a.mtime).slice(0, 300)
}

/** Same contract as the cloud runner's /exec endpoint. */
export async function localExec(tool, args = {}, signal) {
  try {
    if (tool === 'bash') {
      if (!String(args.command || '').trim()) throw new Error('Command is empty.')
      return await runCommand(String(args.command).slice(0, 8_000), signal)
    }
    if (tool === 'write_file') {
      const dest = await inside(args.path)
      await mkdir(path.dirname(dest), { recursive: true })
      await writeFile(dest, String(args.content ?? ''))
      return { code: 0, output: `Wrote ${args.path} (${Buffer.byteLength(String(args.content ?? ''))} bytes)` }
    }
    if (tool === 'read_file') return { code: 0, output: (await readFile(await inside(args.path), 'utf8')).slice(0, 80_000) }
    if (tool === 'list_files') return { code: 0, files: (await listFiles()).map(({ path: p, bytes, mtime }) => ({ path: p, bytes, mtime: Math.round(mtime) })) }
    return { code: 1, output: `Unknown tool ${tool}` }
  } catch (error) {
    return { code: 1, output: `Tool error: ${error.message}` }
  }
}

export async function fileExists(rel) {
  try { return (await stat(await inside(rel))).isFile() } catch { return false }
}

export async function openLocalFile(rel) {
  const abs = await inside(rel)
  const s = await stat(abs)
  if (!s.isFile()) throw new Error('Not a file')
  return { stream: createReadStream(abs), size: s.size }
}
