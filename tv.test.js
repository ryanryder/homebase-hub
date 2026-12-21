const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')
const { createTv } = require('./tv')

// A stand-in for @kud/androidtv-remote: records what was asked of each remote it makes. The test emits the TV's events.
function fakeLibrary(log) {
  const remotes = []
  return {
    remotes,
    RemoteKeyCode: new Proxy({}, { get: (_, name) => name }),
    createAndroidRemote(host, options) {
      const remote = Object.assign(new EventEmitter(), {
        host,
        options,
        start: async () => log.push(['start']),
        stop: () => log.push(['stop']),
        sendCode: (code) => code === '55E148',
        sendKey: (key) => log.push(['key', key]),
        sendAppLink: (link) => log.push(['app', link]),
        sendText: (text) => log.push(['text', text]),
        getCertificate: () => ({ key: 'KEY', cert: 'CERT' }),
      })
      remotes.push(remote)
      return remote
    },
  }
}

const config = { host: '192.0.2.20', apps: { YouTube: 'https://www.youtube.com' } }

function setup({ paired = false, waitMs = 1000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-'))
  const certFile = path.join(dir, 'tv.json')
  if (paired) fs.writeFileSync(certFile, JSON.stringify({ key: 'OLDKEY', cert: 'OLDCERT' }))
  const log = []
  const library = fakeLibrary(log)
  const tv = createTv(config, certFile, library, { waitMs, settleMs: 30 })
  return { tv, log, library, certFile, done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('unpaired: nothing connects, and buttons ask for pairing', async () => {
  const { tv, library, done } = setup()
  try {
    assert.strictEqual(library.remotes.length, 0)
    assert.deepStrictEqual(tv.status(), { paired: false, connected: false, powered: undefined, apps: ['YouTube'] })
    await assert.rejects(() => tv.key('home'), /not paired/)
  } finally {
    done()
  }
})

test('pairing waits for the PIN screen, then saves the certificate once the TV accepts the PIN', async () => {
  const { tv, library, certFile, done } = setup()
  try {
    const pairing = tv.pair()
    const remote = library.remotes[0]
    assert.strictEqual(remote.host, '192.0.2.20')
    assert.strictEqual(remote.options.cert, undefined)
    remote.emit('secret')
    await pairing
    setImmediate(() => remote.emit('ready'))
    await tv.sendPin('55E148')
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(certFile, 'utf8')), { key: 'KEY', cert: 'CERT' })
    assert.strictEqual(tv.status().paired, true)
  } finally {
    done()
  }
})

test('a PIN the TV does not take is refused', async () => {
  const { tv, library, done } = setup()
  try {
    const pairing = tv.pair()
    library.remotes[0].emit('secret')
    await pairing
    await assert.rejects(() => tv.sendPin('000000'), /did not accept/)
  } finally {
    done()
  }
})

test('paired: connects at startup and sends a button only once the TV has settled after reporting its power state', async () => {
  const { tv, log, library, done } = setup({ paired: true })
  try {
    const remote = library.remotes[0]
    assert.deepStrictEqual(remote.options.cert, { key: 'OLDKEY', cert: 'OLDCERT' })
    const press = tv.key('home')
    remote.emit('ready')
    remote.emit('powered', true)
    // The TV ignores a key sent the instant it reports power (seen on a Chromecast with Google TV).
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(!log.some(([what]) => what === 'key'), 'no key before the TV has settled')
    assert.strictEqual(tv.status().connected, false)
    await press
    assert.deepStrictEqual(log.at(-1), ['key', 'KEYCODE_HOME'])
    assert.deepStrictEqual(tv.status(), { paired: true, connected: true, powered: true, apps: ['YouTube'] })
  } finally {
    done()
  }
})

test('apps and text go through once connected; a TV error does not crash the app', async () => {
  const { tv, log, library, done } = setup({ paired: true })
  try {
    const remote = library.remotes[0]
    remote.emit('powered', false)
    remote.emit('error', new Error('Remote error'))
    await tv.app('YouTube')
    await tv.type('bluey')
    assert.deepStrictEqual(log.slice(-2), [['app', 'https://www.youtube.com'], ['text', 'bluey']])
  } finally {
    done()
  }
})

test('refuses buttons, apps and text that are not allowed', async () => {
  const { tv, log, library, done } = setup({ paired: true })
  try {
    library.remotes[0].emit('powered', true)
    await assert.rejects(() => tv.key('format'), /not a TV button/)
    await assert.rejects(() => tv.app('toString'), /not a TV app/)
    await assert.rejects(() => tv.type(''), /1 to 200/)
    await assert.rejects(() => tv.type('x'.repeat(201)), /1 to 200/)
    await assert.rejects(() => tv.type({}), /1 to 200/)
    assert.ok(!log.some(([what]) => ['key', 'app', 'text'].includes(what)))
  } finally {
    done()
  }
})

test('a press that finds the TV quiet times out, and the next one reconnects', async () => {
  const { tv, log, library, done } = setup({ paired: true, waitMs: 100 })
  try {
    await assert.rejects(() => tv.key('home'), /did not answer/)
    const press = tv.key('home')
    assert.strictEqual(library.remotes.length, 2)
    assert.ok(log.some(([what]) => what === 'stop'))
    library.remotes[1].emit('powered', true)
    await press
    assert.deepStrictEqual(log.at(-1), ['key', 'KEYCODE_HOME'])
  } finally {
    done()
  }
})
