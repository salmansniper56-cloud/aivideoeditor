// Vercel: download a file the chat agent created in its workspace.
import { downloadWorkspaceFile } from '../server/chat.mjs'

export default async function chatFile(request, response) {
  const url = new URL(request.url, 'http://local')
  const ws = url.searchParams.get('ws') ?? ''
  if (!/^chat-[a-z0-9-]{6,48}$/.test(ws)) { response.writeHead(400, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: 'Invalid workspace.' })); return }
  try {
    const upstream = await downloadWorkspaceFile(ws, url.searchParams.get('path') ?? '')
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`)
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': upstream.headers.get('content-disposition') || 'attachment', 'cache-control': 'no-store' })
    response.end(Buffer.from(await upstream.arrayBuffer()))
  } catch (error) {
    response.writeHead(404, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: `File download failed: ${error.message}` }))
  }
}
