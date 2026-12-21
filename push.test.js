const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createPush } = require('./push')

const HOST = 'doorbell.example.ts.net'
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'push-')), 'push.json')

test('keeps the same VAPID key across restarts', () => {
  const file = tmpFile()
  assert.strictEqual(createPush(file, HOST).publicKey, createPush(file, HOST).publicKey)
})

test('stores each subscription once and reloads it', async () => {
  const file = tmpFile()
  const sent = []
  const push = createPush(file, HOST, async (sub, body) => sent.push([sub.endpoint, body]))
  push.add({ endpoint: 'https://a' })
  push.add({ endpoint: 'https://a' })
  await createPush(file, HOST, async (sub, body) => sent.push([sub.endpoint, body])).notify({ title: 'Front door', body: 'Motion' })
  assert.deepStrictEqual(sent, [['https://a', JSON.stringify({ title: 'Front door', body: 'Motion' })]])
})

test('drops subscriptions the push service reports as gone', async () => {
  const file = tmpFile()
  const calls = []
  const send = async (sub) => {
    calls.push(sub.endpoint)
    if (sub.endpoint === 'https://dead') throw Object.assign(new Error('gone'), { statusCode: 410 })
  }
  const push = createPush(file, HOST, send)
  push.add({ endpoint: 'https://dead' })
  push.add({ endpoint: 'https://live' })
  await push.notify({ title: 't', body: 'b' })
  await push.notify({ title: 't', body: 'b' })
  assert.deepStrictEqual(calls, ['https://dead', 'https://live', 'https://live'])
})

test('signs alerts as the configured host', async () => {
  const subjects = []
  const push = createPush(tmpFile(), HOST, async (sub, body, options) => subjects.push(options.vapidDetails.subject))
  push.add({ endpoint: 'https://a' })
  await push.notify({ title: 't', body: 'b' })
  assert.deepStrictEqual(subjects, ['https://doorbell.example.ts.net'])
})
