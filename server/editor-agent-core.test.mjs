import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readAgentReply, validateIntent } from './editor-agent-core.mjs'

test('agent accepts only supported edit operations', () => {
  assert.equal(validateIntent({ aspect: '9:16', captions: { style: 'bold' } }), true)
  assert.equal(validateIntent({ aspect: '1080p' }), false)
  assert.equal(validateIntent({ execute: 'arbitrary code' }), false)
})

test('agent reply parser preserves conversational replies without edits', () => {
  const answer = readAgentReply('{"reply":"Hi! What are you editing today?","intent":null,"suggestions":["Add captions"]}')
  assert.equal(answer.reply, 'Hi! What are you editing today?')
  assert.equal(answer.intent, null)
  assert.deepEqual(answer.suggestions, ['Add captions'])
})

test('agent reply parser rejects malformed responses', () => {
  assert.throws(() => readAgentReply('not json'), /did not return JSON/)
  assert.throws(() => readAgentReply('{"reply":"ok","intent":{"aspect":"bad"}}'), /unsupported value/)
})
