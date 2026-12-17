import { agentAvailable, builtinSkillList } from '../server/chat.mjs'
export default function chatConfig(request, response) {
  response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify({ agent: agentAvailable(), skills: builtinSkillList() }))
}
