const test = require('node:test')
const assert = require('node:assert')
const { createRecorder } = require('./recorder')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function setup({ connect = async () => {}, recordToFile = async () => {}, analyze = async () => [], repair = async () => {}, ...options } = {}) {
  const log = []
  // Like ring-client-api: streamVideo starts a session whose onCallEnded fires when the clip is done.
  const camera = {
    name: 'Front door',
    streamVideo: async ({ output: [, seconds, file] }) => {
      log.push(['record', file, Number(seconds)])
      await connect()
      const ended = recordToFile(file, seconds)
      return { onCallEnded: { subscribe: (done) => ended.then(done) }, stop: () => log.push(['stop']) }
    },
  }
  const push = { notify: (n) => log.push(['notify', n.title, n.body]) }
  const record = createRecorder({ camera, outDir: 'clips', push, repair: async (file) => (log.push(['repair', file]), repair(file)), analyze: async (name) => (log.push(['analyze', name]), analyze(name)), cooldownMs: 30, stallMs: 50, ...options })
  return { record, log }
}

test('records a clip, repairs it, then alerts with what was found', async () => {
  const { record, log } = setup({ analyze: async () => ['raccoon'] })
  await record('motion')
  await sleep(10)
  const [alert, start, repair, analyze, found] = [log[0], log[1], log[2], log[3], log[4]]
  assert.deepStrictEqual(alert.slice(0, 3), ['notify', 'Front door', 'Motion detected'])
  assert.strictEqual(start[0], 'record')
  assert.match(start[1], /Front door_.+_motion\.mp4$/)
  assert.strictEqual(start[2], 30)
  assert.deepStrictEqual(repair, ['repair', start[1]])
  assert.match(analyze[1], /^Front door_.+_motion\.mp4$/)
  assert.deepStrictEqual(found, ['notify', 'Raccoon at the front door', 'Motion detected'])
})

test('a doorbell press says someone rang', async () => {
  const { record, log } = setup()
  await record('ding')
  assert.deepStrictEqual(log[0].slice(0, 3), ['notify', 'Front door', 'Someone rang the bell'])
})

test('ignores new events while recording and during the cooldown, then records again', async () => {
  const { record, log } = setup({ recordToFile: () => sleep(10) })
  await Promise.all([record('motion'), record('ding')])
  await record('motion')
  assert.strictEqual(log.filter((l) => l[0] === 'record').length, 1)
  await sleep(40)
  await record('motion')
  assert.strictEqual(log.filter((l) => l[0] === 'record').length, 2)
})

test('a stalled stream is abandoned, skips repair and analysis, and recording works again', async () => {
  const errors = []
  const original = console.error
  console.error = (...args) => errors.push(args.join(' '))
  try {
    let stall = true
    const { record, log } = setup({ recordToFile: () => (stall ? new Promise(() => {}) : Promise.resolve()) })
    await record('motion')
    assert.ok(errors.some((e) => /Recording failed/.test(e)))
    assert.strictEqual(log.filter((l) => l[0] === 'repair' || l[0] === 'analyze').length, 0)
    assert.ok(log.some((l) => l[0] === 'stop'), 'the stalled stream is stopped, not left running')
    stall = false
    await sleep(40)
    await record('motion')
    assert.strictEqual(log.filter((l) => l[0] === 'repair').length, 1)
  } finally {
    console.error = original
  }
})

test('a stream that connects only after the stall timeout is stopped when it does', async () => {
  const original = console.error
  console.error = () => {}
  try {
    const { record, log } = setup({ connect: () => sleep(80) })
    await record('motion')
    await sleep(60)
    assert.ok(log.some((l) => l[0] === 'stop'))
  } finally {
    console.error = original
  }
})

test('a failed repair still analyzes the clip, and a failed analysis does not crash', async () => {
  const errors = []
  const original = console.error
  console.error = (...args) => errors.push(args.join(' '))
  try {
    const { record, log } = setup({ analyze: async () => { throw new Error('no python') }, repair: async () => { throw new Error('bad mp4') } })
    await record('motion')
    await sleep(10)
    assert.ok(log.some((l) => l[0] === 'analyze'))
    assert.ok(errors.some((e) => /Repair failed: bad mp4/.test(e)))
    assert.ok(errors.some((e) => /Analysis failed: no python/.test(e)))
  } finally {
    console.error = original
  }
})
