// Code-change proposals written by the learner.
// A proposal changes source files ONLY after you approve it in the AI Learning page. On approval:
//   1. the current files are backed up to .framecut-learning/backups/<proposal-id>/,
//   2. the edits are applied,
//   3. every touched file is syntax-checked (node --check) and a quick import test is run,
//   4. if any check fails the originals are restored automatically.
// An applied proposal can be rolled back from the same page.
import { execFile } from 'node:child_process'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { LEARNING_DIR, loadKnowledge, saveKnowledge } from './store.mjs'

const run = promisify(execFile)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const EDITABLE_FILES = ['server/autoedit/director.mjs', 'server/autoedit/render.mjs']

// Patterns that a video-editing change has no reason to introduce. A match blocks one-click approval.
const RISK_PATTERNS = [
  [/child_process|\bspawn\s*\(|\bexec(File|Sync)?\s*\(/, 'starts other programs'],
  [/\beval\s*\(|new\s+Function\s*\(/, 'runs dynamically built code'],
  [/process\.env/, 'reads environment variables (API keys live there)'],
  [/\bfetch\s*\(|https?:\/\/|XMLHttpRequest|WebSocket|node:(http|https|net|dgram|tls)/, 'makes network requests'],
  [/\brequire\s*\(|\bimport\s*\(|^\s*import\s/m, 'imports new modules'],
  [/\b(unlink|rm|rmdir|rmSync|unlinkSync|writeFile|writeFileSync|appendFile)\s*\(/, 'writes or deletes files'],
  [/\.env\b|\.ssh|password|token|secret/i, 'mentions credentials'],
  [/atob\s*\(|Buffer\.from\([^)]*base64/, 'decodes hidden data'],
  [/process\.(exit|kill)|\bmovie=|amovie=|sendcmd|zmq/, 'uses risky process or FFmpeg features'],
]

/** Returns a list of human-readable reasons a proposal looks risky ([] = nothing found). */
export function scanForRisk(edits) {
  const reasons = new Set()
  for (const edit of edits) {
    // Only look at what is being added, not what already exists.
    const added = edit.replace.split('\n').filter((line) => !edit.search.includes(line)).join('\n')
    for (const [pattern, reason] of RISK_PATTERNS) if (pattern.test(added)) reasons.add(`${edit.file}: ${reason}`)
  }
  return [...reasons]
}

function find(id) {
  const proposal = loadKnowledge().proposals.find((p) => p.id === id)
  if (!proposal) throw Object.assign(new Error('Proposal not found.'), { status: 404 })
  return proposal
}

// The import test runs without your API keys in its environment.
function cleanEnv() {
  const env = {}
  for (const key of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) if (process.env[key]) env[key] = process.env[key]
  return env
}

async function checkFiles(files) {
  for (const file of files) {
    await run(process.execPath, ['--check', path.join(ROOT, file)], { cwd: ROOT, timeout: 30_000 })
  }
  // Import both modules in a fresh Node process so broken exports or top-level errors are caught too.
  const urls = EDITABLE_FILES.map((f) => JSON.stringify(pathToFileURL(path.join(ROOT, f)).href))
  const script = urls.map((u) => `await import(${u});`).join(' ')
  await run(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, timeout: 30_000, env: cleanEnv() })
}

export async function applyProposal(id) {
  const proposal = find(id)
  if (proposal.status !== 'pending') throw Object.assign(new Error(`This proposal is already ${proposal.status}.`), { status: 409 })
  if (proposal.risk?.length) throw Object.assign(new Error(`Blocked: this change ${proposal.risk.join('; ')}. Review it and apply it by hand if you trust it.`), { status: 422 })

  const files = [...new Set(proposal.edits.map((e) => e.file))]
  if (files.some((f) => !EDITABLE_FILES.includes(f))) throw Object.assign(new Error('Proposal touches a file that is not editable.'), { status: 422 })

  // Re-check against the files as they are now (you may have edited them since the proposal was drafted).
  const current = Object.fromEntries(await Promise.all(files.map(async (f) => [f, await readFile(path.join(ROOT, f), 'utf8')])))
  const next = { ...current }
  for (const edit of proposal.edits) {
    const count = next[edit.file].split(edit.search).length - 1
    if (count !== 1) throw Object.assign(new Error(`The code changed since this was proposed (${edit.file}: match found ${count} times). Reject it; the learner can propose it again.`), { status: 409 })
    next[edit.file] = next[edit.file].replace(edit.search, () => edit.replace)
  }

  const backupDir = path.join(LEARNING_DIR, 'backups', proposal.id)
  await mkdir(backupDir, { recursive: true })
  for (const f of files) await copyFile(path.join(ROOT, f), path.join(backupDir, path.basename(f)))

  for (const f of files) await writeFile(path.join(ROOT, f), next[f])
  try {
    await checkFiles(files)
  } catch (error) {
    for (const f of files) await copyFile(path.join(backupDir, path.basename(f)), path.join(ROOT, f))
    proposal.status = 'failed'
    proposal.error = String(error.stderr || error.message).slice(0, 1500)
    saveKnowledge()
    throw Object.assign(new Error(`The change failed its checks and was undone automatically:\n${proposal.error}`), { status: 422 })
  }
  proposal.status = 'applied'
  proposal.appliedAt = new Date().toISOString()
  proposal.backup = backupDir
  proposal.files = files
  saveKnowledge()
  return { proposal, restartRequired: true }
}

export async function rollbackProposal(id) {
  const proposal = find(id)
  if (proposal.status !== 'applied') throw Object.assign(new Error('Only applied proposals can be rolled back.'), { status: 409 })
  for (const f of proposal.files) {
    const backup = path.join(proposal.backup, path.basename(f))
    if (!existsSync(backup)) throw Object.assign(new Error(`Backup missing for ${f}.`), { status: 500 })
    await copyFile(backup, path.join(ROOT, f))
  }
  proposal.status = 'rolled-back'
  proposal.rolledBackAt = new Date().toISOString()
  saveKnowledge()
  return { proposal, restartRequired: true }
}

export function rejectProposal(id) {
  const proposal = find(id)
  if (proposal.status !== 'pending' && proposal.status !== 'failed') throw Object.assign(new Error(`This proposal is ${proposal.status}.`), { status: 409 })
  proposal.status = 'rejected'
  saveKnowledge()
  return { proposal }
}
