const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const ffmpeg = require('ffmpeg-for-homebridge')
const { createApp } = require('./server')

async function withServer(fn, camera, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'))
  const server = createApp(dir, camera ? [camera] : [], undefined, options).listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await fn(base, dir)
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('lists clips newest first, mp4 only', () =>
  withServer(async (base, dir) => {
    fs.writeFileSync(path.join(dir, 'Door_2026-01-01T00-00-00-000Z_ding.mp4'), 'a')
    fs.writeFileSync(path.join(dir, 'Door_2026-01-02T00-00-00-000Z_motion.mp4'), 'b')
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x')
    const clips = await (await fetch(`${base}/api/clips`)).json()
    assert.deepStrictEqual(
      clips.map((c) => c.name),
      ['Door_2026-01-02T00-00-00-000Z_motion.mp4', 'Door_2026-01-01T00-00-00-000Z_ding.mp4']
    )
  }))

test('clips list their tags and tags can be corrected, which re-tunes the detector', () => {
  const tuned = []
  return withServer(async (base, dir) => {
    fs.writeFileSync(path.join(dir, 'a.mp4'), 'x')
    fs.writeFileSync(path.join(dir, 'tags.json'), JSON.stringify({ 'a.mp4': { detected: { cat: 0.4 } } }))
    assert.deepStrictEqual((await (await fetch(`${base}/api/clips`)).json())[0].tags, ['cat'])
    const res = await fetch(`${base}/api/clips/a.mp4/tags`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ labels: ['raccoon'] }),
    })
    assert.strictEqual(res.status, 204)
    assert.deepStrictEqual((await (await fetch(`${base}/api/clips`)).json())[0].tags, ['raccoon'])
    assert.deepStrictEqual(tuned, [dir])
    await fetch(`${base}/api/clips/a.mp4`, { method: 'DELETE' })
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tags.json'), 'utf8')), {})
  }, undefined, { tune: async (dir) => tuned.push(dir) })
})

test('lists the labels the detector looks for', () =>
  withServer(async (base) => {
    const { labels } = await (await fetch(`${base}/api/labels`)).json()
    assert.ok(labels.includes('raccoon') && labels.includes('package') && labels.includes('person'))
  }))

test('you can add a label, which clips can then be tagged with', () =>
  withServer(async (base, dir) => {
    const add = (label) => fetch(`${base}/api/labels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label }) })
    assert.strictEqual((await add('  Mail Carrier ')).status, 200)
    assert.strictEqual((await add('mail carrier')).status, 200)
    const { labels } = await (await fetch(`${base}/api/labels`)).json()
    assert.strictEqual(labels.at(-1), 'mail carrier')
    assert.strictEqual(labels.filter((l) => l === 'mail carrier').length, 1)
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'labels.json'), 'utf8')).labels, labels)
    for (const bad of ['', '<b>', 'x'.repeat(31), 7, 'Cardboard Box']) assert.strictEqual((await add(bad)).status, 400, `${bad}`)
    fs.writeFileSync(path.join(dir, 'a.mp4'), 'x')
    await fetch(`${base}/api/clips/a.mp4/tags`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ labels: ['mail carrier'] }) })
    assert.deepStrictEqual((await (await fetch(`${base}/api/clips`)).json())[0].tags, ['mail carrier'])
  }, undefined, { tune: async () => {} }))

test('boxes: shows what the model saw, saves the boxes you draw, and goes when the clip does', () =>
  withServer(async (base, dir) => {
    const boxes = (name) => fetch(`${base}/api/clips/${name}/boxes`).then((r) => r.json())
    const draw = (name, frame, body) => fetch(`${base}/api/clips/${name}/boxes/${frame}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const seen = [[0, [['dog', 0.7, [1, 2, 30, 40], 0.1]]], [15, []]]
    for (const n of ['a.mp4', 'b.mp4', 'c.mp4']) fs.writeFileSync(path.join(dir, n), 'x')
    fs.mkdirSync(path.join(dir, 'boxes'))
    fs.writeFileSync(path.join(dir, 'boxes', 'a.mp4.json'), JSON.stringify({ seen }))
    fs.writeFileSync(path.join(dir, 'score-cache.json'), JSON.stringify({ prompts: [], clips: { 'b.mp4': seen }, fps: { 'b.mp4': 24.18 } }))
    assert.deepStrictEqual(await boxes('a.mp4'), { seen, drawn: {} })
    assert.deepStrictEqual(await boxes('b.mp4'), { seen, fps: 24.18, drawn: {} }, 'labeled before boxes existed: from the scoring cache')
    assert.deepStrictEqual(await boxes('c.mp4'), { seen: [], drawn: {} })

    assert.strictEqual((await draw('a.mp4', 0, { boxes: [{ label: 'raccoon', box: [1, 2, 30, 40] }] })).status, 204)
    assert.strictEqual((await draw('a.mp4', 15, { boxes: [] })).status, 204)
    assert.deepStrictEqual((await boxes('a.mp4')).drawn, { 0: [{ label: 'raccoon', box: [1, 2, 30, 40] }], 15: [] })
    for (const bad of [{}, { boxes: [{ label: 'unicorn', box: [1, 2, 3, 4] }] }, { boxes: [{ label: 'cat', box: [1, 2, 3] }] }, { boxes: [{ label: 'cat', box: [1, 2, 3, 'x'] }] }])
      assert.strictEqual((await draw('a.mp4', 0, bad)).status, 400)
    assert.strictEqual((await draw('a.mp4', 'x', { boxes: [] })).status, 400)
    assert.strictEqual((await draw('..%2Fa.mp4', 0, { boxes: [] })).status, 400)

    await fetch(`${base}/api/clips/a.mp4`, { method: 'DELETE' })
    assert.strictEqual(fs.existsSync(path.join(dir, 'boxes', 'a.mp4.json')), false)
  }))

test('serves a clip', () =>
  withServer(async (base, dir) => {
    fs.writeFileSync(path.join(dir, 'a.mp4'), 'video')
    const res = await fetch(`${base}/clips/a.mp4`)
    assert.strictEqual(await res.text(), 'video')
  }))

test('rejects a tags correction without a labels list', () =>
  withServer(async (base, dir) => {
    fs.writeFileSync(path.join(dir, 'a.mp4'), 'x')
    const res = await fetch(`${base}/api/clips/a.mp4/tags`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    assert.strictEqual(res.status, 400)
  }))

test('serves a jpeg thumbnail and delete removes it', () =>
  withServer(async (base, dir) => {
    execFileSync(ffmpeg, ['-f', 'lavfi', '-i', 'testsrc=d=2:s=320x180', path.join(dir, 'a.mp4')], { stdio: 'ignore' })
    const res = await fetch(`${base}/thumbs/a.mp4.jpg`)
    assert.strictEqual(res.headers.get('content-type'), 'image/jpeg')
    assert.ok((await res.arrayBuffer()).byteLength > 100)
    await fetch(`${base}/api/clips/a.mp4`, { method: 'DELETE' })
    assert.strictEqual(fs.existsSync(path.join(dir, 'thumbs', 'a.mp4.jpg')), false)
  }))

test('live view relays the sdp offer and ends the session', async () => {
  const ended = []
  const camera = {
    id: 1,
    createSimpleWebRtcSession: () => ({
      sessionId: 's1',
      start: async (sdp) => `answer-for-${sdp}`,
      end: async () => ended.push('s1'),
      activateCameraSpeaker: async () => ended.push('speaker'),
    }),
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'))
  const server = createApp(dir, [camera]).listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const res = await fetch(`${base}/api/cameras/1/live`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sdp: 'offer' }),
    })
    assert.deepStrictEqual(await res.json(), { sessionId: 's1', sdp: 'answer-for-offer' })
    assert.strictEqual((await fetch(`${base}/api/live/s1/speaker`, { method: 'POST' })).status, 204)
    assert.strictEqual((await fetch(`${base}/api/live/s1`, { method: 'DELETE' })).status, 204)
    assert.deepStrictEqual(ended, ['speaker', 's1'])
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('saves an uploaded browser recording as a manual mp4 clip', () =>
  withServer(async (base, dir) => {
    const webm = path.join(dir, 'in.webm')
    execFileSync(ffmpeg, ['-f', 'lavfi', '-i', 'testsrc=d=1:s=160x90', '-f', 'lavfi', '-i', 'sine=d=1', '-shortest', webm], { stdio: 'ignore' })
    const res = await fetch(`${base}/api/cameras/1/recordings`, { method: 'POST', headers: { 'content-type': 'video/webm' }, body: fs.readFileSync(webm) })
    assert.strictEqual(res.status, 201)
    const clips = await (await fetch(`${base}/api/clips`)).json()
    assert.strictEqual(clips.length, 1)
    assert.match(clips[0].name, /^Front door_.+_manual\.mp4$/)
    assert.ok(clips[0].size > 1000)
  }, { id: 1, name: 'Front door' }, { analyze: async () => {} }))

test('lists the cameras, and camera routes act on the one named', async () => {
  const health = { battery_percentage: '50' }
  const analyzed = []
  const cameras = [
    { id: 1, name: 'Front door', getHealth: async () => health },
    { id: 2, name: 'Garage', getHealth: async () => health },
  ]
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'))
  const server = createApp(dir, cameras, undefined, { analyze: async (d, name, id) => analyzed.push([name.split('_')[0], id]) }).listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    assert.deepStrictEqual(await (await fetch(`${base}/api/cameras`)).json(), [{ id: 1, name: 'Front door' }, { id: 2, name: 'Garage' }])
    assert.strictEqual((await (await fetch(`${base}/api/cameras/2/device`)).json()).name, 'Garage')
    assert.strictEqual((await fetch(`${base}/api/cameras/9/device`)).status, 404)
    const webm = path.join(dir, 'in.webm')
    execFileSync(ffmpeg, ['-f', 'lavfi', '-i', 'testsrc=d=1:s=160x90', webm], { stdio: 'ignore' })
    const res = await fetch(`${base}/api/cameras/2/recordings`, { method: 'POST', headers: { 'content-type': 'video/webm' }, body: fs.readFileSync(webm) })
    assert.match((await res.json()).name, /^Garage_.+_manual\.mp4$/)
    assert.deepStrictEqual(analyzed, [['Garage', 2]])
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ends live sessions that stop pinging and keeps ones that ping', async () => {
  const ended = []
  let n = 0
  const camera = {
    id: 1,
    createSimpleWebRtcSession: () => {
      const id = `s${++n}`
      return { sessionId: id, start: async () => 'answer', end: async () => ended.push(id) }
    },
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'))
  const server = createApp(dir, [camera], undefined, { liveIdleMs: 150 }).listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  const start = () => fetch(`${base}/api/cameras/1/live`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"sdp":"x"}' })
  try {
    await start()
    await start()
    for (let i = 0; i < 8; i++) {
      assert.strictEqual((await fetch(`${base}/api/live/s2/ping`, { method: 'POST' })).status, 204)
      await new Promise((r) => setTimeout(r, 60))
    }
    assert.deepStrictEqual(ended, ['s1'])
    assert.strictEqual((await fetch(`${base}/api/live/s1/ping`, { method: 'POST' })).status, 404)
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed request is logged, and the browser gets the reason without a stack trace', async () => {
  const logged = []
  const original = console.error
  console.error = (...args) => logged.push(args.join(' '))
  try {
    await withServer(async (base) => {
      const res = await fetch(`${base}/api/cameras/1/device`)
      assert.strictEqual(res.status, 500)
      assert.deepStrictEqual(await res.json(), { error: 'Ring is down' })
    }, { id: 1, name: 'Front door', getHealth: async () => { throw new Error('Ring is down') } })
    assert.ok(logged.some((l) => /GET \/api\/cameras\/1\/device failed: Ring is down/.test(l)))
  } finally {
    console.error = original
  }
})

test('reports device battery and health', () =>
  withServer(async (base) => {
    const device = await (await fetch(`${base}/api/cameras/1/device`)).json()
    assert.deepStrictEqual(device, { name: 'Front door', battery: 68, charging: true, signal: 'good', signalDbm: -56, firmware: 'Up to Date', wifi: 'Home', updatedAt: '2026-10-25T19:07:38+00:00' })
  }, {
    id: 1, name: 'Front door', batteryLevel: 70, isCharging: true,
    getHealth: async () => ({ latest_signal_category: 'good', latest_signal_strength: -56, firmware: 'Up to Date', battery_percentage: '68', wifi_name: 'Home', updated_at: '2026-10-25T19:07:38+00:00' }),
  }))

test('refreshing the device wakes the doorbell briefly, then reports its health', async () => {
  const events = []
  let reportedAt = 'old'
  const camera = {
    id: 1, name: 'Front door', isCharging: true,
    startLiveCall: async () => (events.push('wake'), reportedAt = 'new', { stop: () => events.push('stop') }),
    getHealth: async () => (events.push('health'), { battery_percentage: '69', updated_at: reportedAt }),
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'))
  const server = createApp(dir, [camera], undefined, { wakeMs: 10 }).listen(0)
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/cameras/1/device/refresh`, { method: 'POST' })
    assert.strictEqual((await res.json()).updatedAt, 'new')
    assert.deepStrictEqual(events, ['wake', 'stop', 'health'])
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('vacuums: lists them, sends each command to its own robot, and adds one', async () => {
  const commands = []
  const added = []
  const robot = (name) => ({
    status: async () => { if (name === 'Offline') throw new Error('The vacuum did not answer'); return { name, battery: 80 } },
    command: async (action) => { if (action === 'bad') throw new Error('bad is not allowed'); commands.push([name, action]) },
    cleans: () => [{ at: 1, outcome: 'finished' }],
  })
  const robots = { 0: robot('Rosie'), 1: robot('Offline') }
  const vacuums = {
    names: () => ['Rosie', 'Offline'],
    get: (id) => robots[id],
    add: async (body) => { if (!body?.email) throw new Error('Enter your iRobot email and password'); added.push(body); return { added: ['Winky'], failed: [] } },
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'))
  const server = createApp(dir, [], undefined, { vacuums }).listen(0)
  const url = `http://127.0.0.1:${server.address().port}/api/vacuums`
  const add = (body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  try {
    assert.deepStrictEqual(await (await fetch(url)).json(), ['Rosie', 'Offline'])
    assert.deepStrictEqual(await (await fetch(`${url}/0`)).json(), { name: 'Rosie', battery: 80 })
    assert.deepStrictEqual(await (await fetch(`${url}/1/cleans`)).json(), [{ at: 1, outcome: 'finished' }])
    const offline = await fetch(`${url}/1`)
    assert.strictEqual(offline.status, 502)
    assert.match((await offline.json()).error, /did not answer/)
    assert.strictEqual((await fetch(`${url}/1/start`, { method: 'POST' })).status, 204)
    assert.deepStrictEqual(commands, [['Offline', 'start']])
    const bad = await fetch(`${url}/0/bad`, { method: 'POST' })
    assert.strictEqual(bad.status, 502)
    assert.match((await bad.json()).error, /not allowed/)
    assert.strictEqual((await fetch(`${url}/2`)).status, 404)
    assert.strictEqual((await fetch(`${url}/2/start`, { method: 'POST' })).status, 404)
    assert.deepStrictEqual(await (await add({ email: 'me@example.com' })).json(), { added: ['Winky'], failed: [] })
    assert.deepStrictEqual(added, [{ email: 'me@example.com' }])
    const refused = await add({})
    assert.strictEqual(refused.status, 502)
    assert.match((await refused.json()).error, /email and password/)
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('weather and calendar: their data, 502 with the reason on failure, 404 when not set up', async () => {
  const zips = []
  const weather = { get: async () => ({ now: { temperature: 51 } }), setZip: async (zip) => { if (zip === '99999') throw new Error('No place found for ZIP 99999'); zips.push(zip) } }
  const calendar = { get: async () => { throw new Error('Calendar answered 404') } }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'))
  const server = createApp(dir, [], undefined, { weather, calendar }).listen(0)
  const bare = createApp(dir, []).listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    assert.deepStrictEqual(await (await fetch(`${base}/api/weather`)).json(), { now: { temperature: 51 } })
    const zip = (value) => fetch(`${base}/api/weather/zip`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ zip: value }) })
    assert.strictEqual((await zip('03878')).status, 204)
    assert.deepStrictEqual(zips, ['03878'])
    const unknown = await zip('99999')
    assert.strictEqual(unknown.status, 502)
    assert.deepStrictEqual(await unknown.json(), { error: 'No place found for ZIP 99999' })
    const failed = await fetch(`${base}/api/calendar`)
    assert.strictEqual(failed.status, 502)
    assert.deepStrictEqual(await failed.json(), { error: 'Calendar answered 404' })
    for (const what of ['weather', 'calendar']) assert.strictEqual((await fetch(`http://127.0.0.1:${bare.address().port}/api/${what}`)).status, 404)
  } finally {
    server.close()
    bare.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('tv: status, pairing, buttons and apps; errors as 502; no typing route; 404 when none is set up', async () => {
  const calls = []
  const tv = {
    status: () => ({ paired: true, connected: true, powered: true, apps: ['YouTube'] }),
    playing: async () => ({ app: 'YouTube' }),
    pair: async () => calls.push(['pair']),
    sendPin: async (pin) => calls.push(['pin', pin]),
    key: async (name) => { if (name === 'format') throw new Error('format is not a TV button'); calls.push(['key', name]) },
    app: async (name) => calls.push(['app', name]),
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'))
  const server = createApp(dir, [], undefined, { tv }).listen(0)
  const bare = createApp(dir, []).listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  try {
    assert.deepStrictEqual(await (await fetch(`${base}/api/tv`)).json(), tv.status())
    assert.deepStrictEqual(await (await fetch(`${base}/api/tv/playing`)).json(), { app: 'YouTube' })
    for (const url of ['/api/tv/pair', '/api/tv/pair/55E148', '/api/tv/key/home', '/api/tv/app/YouTube']) assert.strictEqual((await post(url)).status, 204)
    assert.strictEqual((await post('/api/tv/text', { text: 'bluey' })).status, 404)
    assert.deepStrictEqual(calls, [['pair'], ['pin', '55E148'], ['key', 'home'], ['app', 'YouTube']])
    const bad = await post('/api/tv/key/format')
    assert.strictEqual(bad.status, 502)
    assert.match((await bad.json()).error, /not a TV button/)
    assert.strictEqual((await fetch(`http://127.0.0.1:${bare.address().port}/api/tv`)).status, 404)
  } finally {
    server.close()
    bare.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const subscription = (endpoint) => ({ endpoint, keys: { p256dh: 'k', auth: 'a' } })

test('push: exposes the public key and stores subscriptions from real push services only', async () => {
  const added = []
  const push = { publicKey: 'pub123', add: (s) => added.push(s) }
  const server = createApp(os.tmpdir(), undefined, push).listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  const subscribe = (body) =>
    fetch(`${base}/api/push/subscribe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  try {
    assert.deepStrictEqual(await (await fetch(`${base}/api/push/key`)).json(), { publicKey: 'pub123' })
    for (const endpoint of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/x', 'https://updates.push.services.mozilla.com/x']) {
      assert.strictEqual((await subscribe(subscription(endpoint))).status, 204)
    }
    for (const bad of [subscription('https://evil.example/x'), subscription('http://fcm.googleapis.com/x'), subscription('https://fcm.googleapis.com.evil.example/x'), { endpoint: 'https://fcm.googleapis.com/x' }, 'nope']) {
      assert.strictEqual((await subscribe(bad)).status, 400)
    }
    assert.strictEqual(added.length, 3)
  } finally {
    server.close()
  }
})

// fetch cannot set Host, so these talk to the server directly.
const status = (base, { method = 'GET', path = '/api/labels', headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: new URL(base).port, method, path, headers }, (res) => (res.resume(), resolve(res.statusCode)))
    req.on('error', reject).end()
  })

test('refuses requests addressed to a host that is not ours (DNS rebinding)', () =>
  withServer(
    async (base) => {
      assert.strictEqual(await status(base, { headers: { host: 'evil.example' } }), 403)
      assert.strictEqual(await status(base, { headers: { host: 'localhost:3000' } }), 200)
      assert.strictEqual(await status(base, { headers: { host: 'doorbell.example.ts.net:8443' } }), 200)
    },
    undefined,
    { host: 'doorbell.example.ts.net' }
  ))

test('refuses writes that come from another website', () =>
  withServer(async (base, dir) => {
    fs.writeFileSync(path.join(dir, 'a.mp4'), 'video')
    const del = (origin) => status(base, { method: 'DELETE', path: '/api/clips/a.mp4', headers: origin ? { origin } : {} })
    assert.strictEqual(await del('https://evil.example'), 403)
    assert.ok(fs.existsSync(path.join(dir, 'a.mp4')))
    assert.strictEqual(await del('https://doorbell.example.ts.net:8443'), 204)
  }, undefined, { host: 'doorbell.example.ts.net' }))

test('refuses a host that is not the configured one', () =>
  withServer(
    async (base) => assert.strictEqual(await status(base, { headers: { host: 'other.example.ts.net' } }), 403),
    undefined,
    { host: 'doorbell.example.ts.net' }
  ))

test('refuses uploads that are not video', () =>
  withServer(async (base) => {
    const res = await fetch(`${base}/api/cameras/1/recordings`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hi' })
    assert.strictEqual(res.status, 415)
  }, { id: 1, name: 'Front door' }))

test('refuses an upload over 1 GB before reading it', () =>
  withServer(async (base, dir) => {
    const { port } = new URL(base)
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/cameras/1/recordings', headers: { 'content-type': 'video/webm', 'content-length': 2 * 1024 ** 3 } })
      req.on('response', (res) => { resolve(res.statusCode); req.destroy() })
      req.on('error', reject)
      req.flushHeaders()
    })
    assert.strictEqual(status, 413)
    assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), [])
  }, { id: 1, name: 'Front door' }))

test('does not announce the framework', () =>
  withServer(async (base) => {
    assert.strictEqual((await fetch(`${base}/api/labels`)).headers.get('x-powered-by'), null)
  }))

test('deletes a clip', () =>
  withServer(async (base, dir) => {
    fs.writeFileSync(path.join(dir, 'a.mp4'), 'video')
    const res = await fetch(`${base}/api/clips/a.mp4`, { method: 'DELETE' })
    assert.strictEqual(res.status, 204)
    assert.strictEqual(fs.existsSync(path.join(dir, 'a.mp4')), false)
  }))

test('delete rejects path traversal and non-mp4', () =>
  withServer(async (base, dir) => {
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'x')
    for (const bad of ['..%2Fserver.js', 'keep.txt']) {
      const res = await fetch(`${base}/api/clips/${bad}`, { method: 'DELETE' })
      assert.strictEqual(res.status, 400)
    }
    assert.ok(fs.existsSync(path.join(dir, 'keep.txt')))
  }))
