// Vercel: stream a file the chat agent created in its workspace (download, or inline for media players).
import { serveWorkspaceFile } from '../server/chat.mjs'

export const config = { maxDuration: 300 }

export default async function chatFile(request, response) {
  await serveWorkspaceFile(new URL(request.url, 'http://local'), response)
}
