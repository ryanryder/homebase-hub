const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const tls = require('tls')
const { createRequire } = require('module')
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

test('apps go through once connected; a TV error does not crash the app', async () => {
  const { tv, log, library, done } = setup({ paired: true })
  try {
    const remote = library.remotes[0]
    remote.emit('powered', false)
    remote.emit('error', new Error('Remote error'))
    await tv.app('YouTube')
    assert.deepStrictEqual(log.at(-1), ['app', 'https://www.youtube.com'])
  } finally {
    done()
  }
})

test('refuses buttons and apps that are not allowed', async () => {
  const { tv, log, library, done } = setup({ paired: true })
  try {
    library.remotes[0].emit('powered', true)
    await assert.rejects(() => tv.key('format'), /not a TV button/)
    await assert.rejects(() => tv.app('toString'), /not a TV app/)
    assert.ok(!log.some(([what]) => ['key', 'app'].includes(what)))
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

const LIBRARY = path.join(__dirname, 'node_modules/@kud/androidtv-remote/dist')

// A TV on this machine, spoken to by the real library: greets each connection, and keeps the messages it gets back.
async function withFakeTv(fn) {
  const fromLibrary = createRequire(path.join(LIBRARY, 'index.js'))
  const forge = fromLibrary('node-forge')
  const Message = fromLibrary('protobufjs').loadSync(path.join(LIBRARY, 'remotemessage.proto')).lookupType('remote.RemoteMessage')
  const encode = (message) => Buffer.from(Message.encodeDelimited(Message.fromObject(message)).finish())
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const x509 = forge.pki.createCertificate()
  Object.assign(x509, { publicKey: keys.publicKey, serialNumber: '01' })
  x509.validity.notAfter = new Date(Date.now() + 86400000)
  x509.sign(keys.privateKey, forge.md.sha256.create())
  const cert = { key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(x509) }

  const sockets = []
  const received = []
  const server = tls.createServer(cert, (socket) => {
    sockets.push(socket)
    socket.on('error', () => {})
    socket.on('data', (data) => {
      for (const reader = fromLibrary('protobufjs').Reader.create(data); reader.pos < reader.len; ) received.push(Message.toObject(Message.decodeDelimited(reader)))
    })
    socket.write(encode({ remoteConfigure: { code1: 639 } }))
    socket.write(encode({ remoteStart: { started: true } }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-'))
  const certFile = path.join(dir, 'tv.json')
  fs.writeFileSync(certFile, JSON.stringify(cert))
  const library = await import('@kud/androidtv-remote')
  let remote
  const createAndroidRemote = (host, options) => (remote = library.createAndroidRemote(host, { ...options, remote_port: server.address().port }))
  const tv = createTv({ host: '127.0.0.1' }, certFile, { ...library, createAndroidRemote }, { waitMs: 4000, settleMs: 50 })
  const until = async (what, check) => {
    for (const end = Date.now() + 4000; !check(); await new Promise((resolve) => setTimeout(resolve, 20))) assert.ok(Date.now() < end, `timed out: ${what}`)
  }
  try {
    await fn({ tv, sockets, received, encode, until })
  } finally {
    remote.stop()
    for (const socket of sockets) socket.destroy()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const pongs = (received) => received.filter((m) => m.remotePingResponse).map((m) => m.remotePingResponse.val1)

test('long messages, and several arriving together or in pieces, are all answered (they used to jam the library for good)', () =>
  withFakeTv(async ({ tv, sockets, received, encode, until }) => {
    await until('first connection', () => tv.status().connected)
    const ping = (val1) => encode({ remotePingRequest: { val1 } })
    const long = encode({ remoteImeKeyInject: { appInfo: { appPackage: 'x'.repeat(200) } } })
    // A text box message without app details must not crash the app either.
    const bytes = Buffer.concat([ping(1), ping(2), long, encode({ remoteImeKeyInject: {} }), ping(3)])
    sockets[0].write(bytes.subarray(0, 40))
    await new Promise((resolve) => setTimeout(resolve, 50))
    sockets[0].write(bytes.subarray(40))
    await until('three answers', () => pongs(received).length === 3)
    assert.deepStrictEqual(pongs(received), [1, 2, 3])
  }))

test('a drop, even halfway through a message, shows as not connected, and the next connection works', () =>
  withFakeTv(async ({ tv, sockets, received, encode, until }) => {
    await until('first connection', () => tv.status().connected)
    sockets[0].write(encode({ remotePingRequest: { val1: 300 } }).subarray(0, 2))
    await new Promise((resolve) => setTimeout(resolve, 50))
    sockets[0].destroy()
    await until('the drop to show', () => !tv.status().connected)
    await tv.key('home')
    await until('the press to arrive', () => received.some((m) => m.remoteKeyInject))
    assert.strictEqual(sockets.length, 2)
  }))
