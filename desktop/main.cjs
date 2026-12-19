// SalmanAI Desktop: runs the SalmanAI server on this PC (with the agent working in one chosen folder)
// and shows the chat UI in an app window.
const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

const APP_DIR = path.join(__dirname, 'bundle')
const CONFIG = () => path.join(app.getPath('userData'), 'config.json')

let win = null
let server = null
let port = 0

function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG(), 'utf8')) } catch { return {} }
}
function writeConfig(patch) {
  const next = { ...readConfig(), ...patch }
  fs.mkdirSync(path.dirname(CONFIG()), { recursive: true })
  fs.writeFileSync(CONFIG(), JSON.stringify(next, null, 2))
  return next
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.unref()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
  })
}

async function waitForServer(url, ms = 20000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try { const r = await fetch(url); if (r.ok) return true } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

async function startServer() {
  stopServer()
  const cfg = readConfig()
  port = await freePort()
  const dataDir = path.join(app.getPath('userData'), 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  // Electron's own Node runs the server (no separate Node install needed).
  server = spawn(process.execPath, [path.join(APP_DIR, 'server', 'index.mjs')], {
    cwd: dataDir,
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NVIDIA_API_KEY: cfg.apiKey || '',
      NVIDIA_API_PORT: String(port),
      LOCAL_WORKSPACE: cfg.folder || '',
      SERVE_STATIC: path.join(APP_DIR, 'dist'),
      SKILLS_DIR: path.join(APP_DIR, 'skills'),
      LEARNING_ENABLED: 'false',
    },
  })
  const log = fs.createWriteStream(path.join(app.getPath('userData'), 'server.log'), { flags: 'a' })
  server.stdout.pipe(log); server.stderr.pipe(log)
  server.on('exit', (code) => { if (code && win && !win.isDestroyed()) log.write(`server exited with ${code}\n`) })
  const ok = await waitForServer(`http://127.0.0.1:${port}/api/chat-config`)
  if (!ok) throw new Error(`The SalmanAI server did not start. See ${path.join(app.getPath('userData'), 'server.log')}`)
}

function stopServer() {
  if (server && !server.killed) server.kill()
  server = null
}

function buildMenu() {
  const cfg = readConfig()
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'SalmanAI', submenu: [
      { label: `Folder: ${cfg.folder || 'not set'}`, enabled: false },
      { label: 'Change working folder…', click: () => changeFolder() },
      { label: 'Open working folder', click: () => cfg.folder && shell.openPath(cfg.folder) },
      { label: 'Settings (API key)…', click: () => showSetup() },
      { type: 'separator' },
      { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }] },
  ]))
}

function createWindow() {
  if (win && !win.isDestroyed()) return win
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 420, minHeight: 560,
    title: 'SalmanAI', backgroundColor: '#262624', autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  win.once('ready-to-show', () => win.show())
  // Links to websites open in the normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url) && !url.startsWith(`http://127.0.0.1:${port}`)) shell.openExternal(url)
    return { action: url.startsWith('blob:') ? 'allow' : 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://127.0.0.1:${port}`) && !url.startsWith('file:')) { e.preventDefault(); shell.openExternal(url) }
  })
  win.on('closed', () => { win = null })
  return win
}

async function showChat() {
  createWindow()
  buildMenu()
  try {
    await startServer()
    await win.loadURL(`http://127.0.0.1:${port}/`)
  } catch (error) {
    dialog.showErrorBox('SalmanAI', error.message)
  }
}

function showSetup() {
  createWindow()
  win.loadFile(path.join(__dirname, 'setup.html'))
}

async function changeFolder() {
  const r = await dialog.showOpenDialog(win, { title: 'Choose the folder SalmanAI may work in', properties: ['openDirectory', 'createDirectory'] })
  if (r.canceled || !r.filePaths[0]) return
  writeConfig({ folder: r.filePaths[0] })
  await showChat()
}

ipcMain.handle('setup:load', () => { const c = readConfig(); return { apiKey: c.apiKey || '', folder: c.folder || '' } })
ipcMain.handle('setup:pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose the folder SalmanAI may work in', properties: ['openDirectory', 'createDirectory'] })
  return r.canceled ? '' : r.filePaths[0]
})
ipcMain.handle('setup:save', async (_e, data) => {
  const apiKey = String(data?.apiKey || '').trim()
  const folder = String(data?.folder || '').trim()
  if (!apiKey) return { error: 'Please paste your NVIDIA API key.' }
  if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return { error: 'That folder does not exist.' }
  writeConfig({ apiKey, folder })
  await showChat()
  return { ok: true }
})
ipcMain.handle('desktop:change-folder', () => changeFolder())
ipcMain.handle('desktop:open-folder', () => { const f = readConfig().folder; if (f) shell.openPath(f) })
ipcMain.handle('desktop:open-settings', () => showSetup())

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
  app.whenReady().then(() => {
    const cfg = readConfig()
    if (cfg.apiKey && cfg.folder && fs.existsSync(cfg.folder)) showChat()
    else showSetup()
  })
  app.on('window-all-closed', () => { stopServer(); app.quit() })
  app.on('before-quit', () => stopServer())
}
