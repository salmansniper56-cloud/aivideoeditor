// Builds the web UI and copies it, the server and the skills into desktop/app/ for Electron to run.
const { execSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const app = path.join(__dirname, 'app')
console.log('Building the web UI (vite build)…')
execSync('npx vite build', { cwd: root, stdio: 'inherit' })
fs.rmSync(app, { recursive: true, force: true })
fs.mkdirSync(app, { recursive: true })
for (const dir of ['dist', 'server', 'skills']) {
  fs.cpSync(path.join(root, dir), path.join(app, dir), { recursive: true, filter: (src) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(src) && !src.endsWith('.test.mjs') })
}
// The server is ESM (.mjs) and only uses Node built-ins, so no npm packages are needed at runtime.
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ type: 'module', private: true }, null, 2))
console.log('desktop/app is ready.')
