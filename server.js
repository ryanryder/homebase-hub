const express = require('express')
const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const { pipeline } = require('stream/promises')
const ffmpeg = require('ffmpeg-for-homebridge')
const { transcode } = require('./media')
const { writeAtomic } = require('./files')
const { analyzeClip, labelsOf, readBoxes, readTags, removeBoxes, removeTags, tuneDetector, updateBoxes, updateTags } = require('./tags')
const { labels: defaultLabels, prompts } = require('./labels.json')

const UPLOAD_LIMIT = 1024 ** 3

// Where a browser's push subscription may point: the real push services only, never an arbitrary URL.
const PUSH_SERVICE = /^https:\/\/([\w-]+\.)*(googleapis\.com|push\.apple\.com|mozilla\.com|notify\.windows\.com)\//

function createApp(clipsDir, cameras, push, { host, liveIdleMs = 30000, wakeMs = 3000, vacuums, tv, weather, calendar, analyze = analyzeClip, tune = tuneDetector } = {}) {
  const app = express()
  // Names this app answers to. Anything else (a rebound DNS name, a foreign Origin) is refused.
  const hosts = ['localhost', '127.0.0.1', host]
  // id -> { session, seen }. The page pings while it is open; a session that goes quiet is ended so the doorbell
  // does not stay in live view (blue ring, battery drain) after a closed tab, sleeping phone or dropped network.
  const liveSessions = new Map()
  setInterval(() => {
    for (const [id, live] of liveSessions) {
      if (Date.now() - live.seen < liveIdleMs) continue
      liveSessions.delete(id)
      live.session.end().catch(() => {})
    }
  }, liveIdleMs / 3).unref()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    const { origin } = req.headers
    const fromOtherSite = origin !== undefined && !(URL.canParse(origin) && hosts.includes(new URL(origin).hostname))
    if (!hosts.includes(req.hostname) || fromOtherSite) return res.sendStatus(403)
    next()
  })
  app.use(express.json())
  app.param('camera', (req, res, next, id) => {
    req.camera = cameras.find((c) => String(c.id) === id)
    req.camera ? next() : res.sendStatus(404)
  })

  app.get('/api/cameras', (req, res) => res.json(cameras.map(({ id, name }) => ({ id, name }))))

  app.get('/api/clips', (req, res) => {
    const tags = readTags(clipsDir)
    const clips = fs
      .readdirSync(clipsDir)
      .filter((name) => name.endsWith('.mp4'))
      .map((name) => ({ name, size: fs.statSync(path.join(clipsDir, name)).size, tags: labelsOf(tags[name]) }))
      .sort((a, b) => b.name.localeCompare(a.name))
    res.json(clips)
  })

  app.delete('/api/clips/:name', (req, res) => {
    const { name } = req.params
    if (path.basename(name) !== name || !name.endsWith('.mp4')) return res.sendStatus(400)
    fs.rmSync(path.join(clipsDir, name), { force: true })
    fs.rmSync(path.join(clipsDir, 'thumbs', `${name}.jpg`), { force: true })
    removeTags(clipsDir, name)
    removeBoxes(clipsDir, name)
    res.sendStatus(204)
  })

  // The words the detector looks for: the defaults, until you add one (clips/labels.json).
  const labelsFile = path.join(clipsDir, 'labels.json')
  const currentLabels = () => (fs.existsSync(labelsFile) ? JSON.parse(fs.readFileSync(labelsFile, 'utf8')).labels : defaultLabels)
  app.get('/api/labels', (req, res) => res.json({ labels: currentLabels() }))

  // The detector is open-vocabulary, so a new word needs no training: the next clip is checked for it too. A word the
  // model already uses for another label (labels.json prompts) would be reported as that label, so it is refused.
  app.post('/api/labels', (req, res) => {
    const label = typeof req.body?.label === 'string' ? req.body.label.trim().toLowerCase() : ''
    if (!/^[a-z][a-z -]{0,29}$/.test(label) || Object.values(prompts).includes(label)) return res.sendStatus(400)
    const labels = currentLabels()
    if (!labels.includes(label)) writeAtomic(labelsFile, JSON.stringify({ labels: [...labels, label] }))
    res.json({ labels: currentLabels() })
  })

  app.post('/api/clips/:name/tags', (req, res) => {
    const { name } = req.params
    if (path.basename(name) !== name || !name.endsWith('.mp4') || !Array.isArray(req.body?.labels)) return res.sendStatus(400)
    const labels = currentLabels()
    updateTags(clipsDir, name, { corrected: req.body.labels.filter((l) => labels.includes(l)) })
    tune(clipsDir).catch((e) => console.error('Tuning failed:', e.message))
    res.sendStatus(204)
  })

  const isClip = (name) => path.basename(name) === name && name.endsWith('.mp4')
  app.get('/api/clips/:name/boxes', (req, res) => (isClip(req.params.name) ? res.json(readBoxes(clipsDir, req.params.name)) : res.sendStatus(400)))

  // The boxes you drew on one frame; an empty list says nothing is there.
  app.put('/api/clips/:name/boxes/:frame', (req, res) => {
    const { name, frame } = req.params
    const boxes = req.body?.boxes
    const labels = currentLabels()
    const valid = (b) => labels.includes(b?.label) && Array.isArray(b.box) && b.box.length === 4 && b.box.every(Number.isFinite)
    if (!isClip(name) || !/^\d+$/.test(frame) || !Array.isArray(boxes) || !boxes.every(valid)) return res.sendStatus(400)
    updateBoxes(clipsDir, name, { drawn: { ...readBoxes(clipsDir, name).drawn, [frame]: boxes.map(({ label, box }) => ({ label, box })) } })
    res.sendStatus(204)
  })

  app.get('/thumbs/:name', (req, res) => {
    const clip = req.params.name.replace(/\.jpg$/, '')
    if (path.basename(clip) !== clip || !clip.endsWith('.mp4')) return res.sendStatus(400)
    const thumb = path.join(clipsDir, 'thumbs', req.params.name)
    if (fs.existsSync(thumb)) return res.sendFile(thumb)
    fs.mkdirSync(path.dirname(thumb), { recursive: true })
    execFile(ffmpeg, ['-ss', '1', '-i', path.join(clipsDir, clip), '-frames:v', '1', '-vf', 'scale=320:-1', thumb], (err) =>
      err ? res.sendStatus(500) : res.sendFile(thumb)
    )
  })

  const deviceInfo = async (camera) => {
    const health = await camera.getHealth()
    return {
      name: camera.name,
      battery: Number(health.battery_percentage),
      charging: camera.isCharging,
      signal: health.latest_signal_category,
      signalDbm: health.latest_signal_strength,
      firmware: health.firmware,
      wifi: health.wifi_name,
      updatedAt: health.updated_at,
    }
  }

  app.get('/api/cameras/:camera/device', async (req, res) => res.json(await deviceInfo(req.camera)))

  // The doorbell sends a fresh health report when it wakes, so a short live call prompts one.
  app.post('/api/cameras/:camera/device/refresh', async (req, res) => {
    const call = await req.camera.startLiveCall()
    await new Promise((resolve) => setTimeout(resolve, wakeMs))
    call.stop()
    res.json(await deviceInfo(req.camera))
  })

  app.param('vacuum', (req, res, next, id) => {
    req.vacuum = vacuums.get(id)
    req.vacuum ? next() : res.sendStatus(404)
  })

  app.get('/api/vacuums', (req, res) => res.json(vacuums.names()))

  app.post('/api/vacuums', async (req, res) => {
    try {
      res.json(await vacuums.add(req.body))
    } catch (e) {
      res.status(502).json({ error: e.message })
    }
  })

  app.get('/api/vacuums/:vacuum', async (req, res) => {
    try {
      res.json(await req.vacuum.status())
    } catch (e) {
      res.status(502).json({ error: e.message })
    }
  })

  app.get('/api/vacuums/:vacuum/cleans', (req, res) => res.json(req.vacuum.cleans()))

  app.post('/api/vacuums/:vacuum/:action', async (req, res) => {
    try {
      await req.vacuum.command(req.params.action)
      res.sendStatus(204)
    } catch (e) {
      res.status(502).json({ error: e.message })
    }
  })

  // Weather, the family calendar and what the TV is playing: 404 when not set up, 502 with the reason when the outside service fails.
  for (const [name, source] of Object.entries({ weather, calendar, 'tv/playing': tv && { get: tv.playing } }))
    app.get(`/api/${name}`, async (req, res) => {
      if (!source) return res.sendStatus(404)
      try {
        res.json(await source.get())
      } catch (e) {
        res.status(502).json({ error: e.message })
      }
    })

  app.post('/api/weather/zip', async (req, res) => {
    if (!weather) return res.sendStatus(404)
    try {
      await weather.setZip(req.body?.zip)
      res.sendStatus(204)
    } catch (e) {
      res.status(502).json({ error: e.message })
    }
  })

  // TV remote: 404 when no TV is set up; the TV's refusals and timeouts come back as 502 with the reason.
  const tvRoute = (fn) => async (req, res) => {
    if (!tv) return res.sendStatus(404)
    try {
      await fn(req)
      res.sendStatus(204)
    } catch (e) {
      res.status(502).json({ error: e.message })
    }
  }
  app.get('/api/tv', (req, res) => (tv ? res.json(tv.status()) : res.sendStatus(404)))
  app.post('/api/tv/pair', tvRoute(() => tv.pair()))
  app.post('/api/tv/pair/:pin', tvRoute((req) => tv.sendPin(req.params.pin)))
  app.post('/api/tv/key/:key', tvRoute((req) => tv.key(req.params.key)))
  app.post('/api/tv/app/:name', tvRoute((req) => tv.app(req.params.name)))

  app.post('/api/cameras/:camera/live', async (req, res) => {
    const session = req.camera.createSimpleWebRtcSession()
    try {
      const sdp = await session.start(req.body.sdp)
      liveSessions.set(session.sessionId, { session, seen: Date.now() })
      res.json({ sessionId: session.sessionId, sdp })
    } catch (e) {
      res.status(502).json({ error: e.message })
    }
  })

  app.post('/api/live/:id/ping', (req, res) => {
    const live = liveSessions.get(req.params.id)
    if (!live) return res.sendStatus(404)
    live.seen = Date.now()
    res.sendStatus(204)
  })

  app.post('/api/live/:id/speaker', async (req, res) => {
    const live = liveSessions.get(req.params.id)
    if (!live) return res.sendStatus(404)
    await live.session.activateCameraSpeaker()
    res.sendStatus(204)
  })

  app.delete('/api/live/:id', async (req, res) => {
    const live = liveSessions.get(req.params.id)
    liveSessions.delete(req.params.id)
    await live?.session.end()
    res.sendStatus(204)
  })

  // The browser records live view (video plus any talk audio) and uploads it; transcode to mp4 like every other clip.
  // The upload streams to disk rather than memory, and one that says it is too big is refused before it is read.
  app.post('/api/cameras/:camera/recordings', async (req, res) => {
    if (!req.is('video/*')) return res.sendStatus(415)
    const length = Number(req.headers['content-length'])
    if (!length) return res.sendStatus(411)
    if (length > UPLOAD_LIMIT) return res.sendStatus(413)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const name = `${req.camera.name}_${stamp}_manual.mp4`
    const upload = path.join(clipsDir, `upload-${stamp}.tmp`)
    const part = path.join(clipsDir, `${name}.part`)
    try {
      await pipeline(req, fs.createWriteStream(upload))
      await transcode(upload, part)
      fs.renameSync(part, path.join(clipsDir, name))
    } finally {
      fs.rmSync(upload, { force: true })
      fs.rmSync(part, { force: true })
    }
    analyze(clipsDir, name, req.camera.id).catch((e) => console.error('Analysis failed:', e.message))
    res.status(201).json({ name })
  })

  app.get('/api/push/key', (req, res) => res.json({ publicKey: push.publicKey }))

  app.post('/api/push/subscribe', (req, res) => {
    const { endpoint, keys } = req.body ?? {}
    if (!PUSH_SERVICE.test(endpoint) || typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string') return res.sendStatus(400)
    push.add({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } })
    res.sendStatus(204)
  })

  app.use('/clips', express.static(clipsDir))
  app.use(express.static(path.join(__dirname, 'public')))

  // Express's own handler would send the stack trace, which shows this PC's folders. Log it here instead.
  app.use((err, req, res, next) => {
    console.error(`${req.method} ${req.path} failed:`, err.message)
    res.status(err.status ?? 500).json({ error: err.message })
  })
  return app
}

module.exports = { createApp }
