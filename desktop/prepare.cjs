// Builds the web UI and copies it, the server and the skills into desktop/bundle/ for Electron to run.
// (Not named 'app': electron-builder treats a folder called app/ as a separate application package.)
const { execSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const app = path.join(__dirname, 'bundle')
console.log('Building the web UI (vite build)…')
execSync('npx vite build', { cwd: root, stdio: 'inherit' })
fs.rmSync(app, { recursive: true, force: true })
fs.mkdirSync(app, { recursive: true })
for (const dir of ['dist', 'server', 'skills']) {
  fs.cpSync(path.join(root, dir), path.join(app, dir), { recursive: true, filter: (src) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(src) && !src.endsWith('.test.mjs') })
}
console.log('desktop/bundle is ready.')
