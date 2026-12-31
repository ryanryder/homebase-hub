const fs = require('fs')
const { cached } = require('./cached')
const { nowPlaying } = require('./cast')
const { writeAtomic } = require('./files')

// Buttons the remote offers, by the names the page uses. Anything else is refused.
const KEYS = {
  up: 'KEYCODE_DPAD_UP',
  down: 'KEYCODE_DPAD_DOWN',
  left: 'KEYCODE_DPAD_LEFT',
  right: 'KEYCODE_DPAD_RIGHT',
  ok: 'KEYCODE_DPAD_CENTER',
  back: 'KEYCODE_BACK',
  home: 'KEYCODE_HOME',
  volume_up: 'KEYCODE_VOLUME_UP',
  volume_down: 'KEYCODE_VOLUME_DOWN',
  mute: 'KEYCODE_VOLUME_MUTE',
  power: 'KEYCODE_POWER',
  play_pause: 'KEYCODE_MEDIA_PLAY_PAUSE',
}

// A Google TV over the Android TV Remote v2 protocol. One connection stays open, so presses feel instant; the TV allows
// several remotes at once. No typing: in testing (2026-12-21) the TV ignored text sent this way, in YouTube and in
// Google TV search; search with the arrows on the TV's own keyboard instead. `library` is @kud/androidtv-remote,
// passed in because it is an ES module and for tests.
// certFile holds the pairing certificate: whoever has it can control the TV, so it is gitignored like the other secrets.
function createTv({ host, apps = {} }, certFile, { createAndroidRemote, RemoteKeyCode }, { waitMs = 15000, settleMs = 1000 } = {}) {
  let remote
  let live = false
  let powered
  let since = 0
  const readCert = () => JSON.parse(fs.readFileSync(certFile, 'utf8'))

  const connect = (cert) => {
    remote?.stop()
    live = false
    since = Date.now()
    const current = createAndroidRemote(host, { cert, service_name: 'Homebase' })
    remote = current
    // The TV refuses keys before its first power report, and silently drops one sent the instant that report arrives
    // (both seen on a Chromecast with Google TV), so the session counts as live a moment after it.
    let settle
    remote.on('powered', (on) => {
      powered = on
      settle = setTimeout(() => {
        live = true
        current.emit('live')
      }, settleMs)
    })
    // 'closed' comes from our patch of the library (patches/): without it a dead connection still counted as live.
    remote.on('closed', () => {
      clearTimeout(settle)
      live = false
    })
    // Without a listener an 'error' event would throw and stop the whole app.
    remote.on('error', (e) => console.error(`TV: ${e.message}`))
    remote.start().catch((e) => console.error(`TV: ${e.message}`))
  }

  const next = (event) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The TV did not answer')), waitMs)
      remote.once(event, () => {
        clearTimeout(timer)
        resolve()
      })
    })

  // The library reconnects after most drops but not when the TV was unreachable, so a press that finds it quiet for
  // longer than waitMs starts over.
  const whenLive = async () => {
    if (live) return
    if (!fs.existsSync(certFile)) throw new Error('The TV is not paired')
    if (Date.now() - since > waitMs) connect(readCert())
    await next('live')
  }

  if (fs.existsSync(certFile)) connect(readCert())

  return {
    status: () => ({ paired: fs.existsSync(certFile), connected: live, powered, apps: Object.keys(apps) }),
    playing: cached(() => nowPlaying(host), 4000),
    pair: () => {
      connect(undefined)
      return next('secret')
    },
    sendPin: async (pin) => {
      if (!remote?.sendCode(pin)) throw new Error('The TV did not accept that PIN')
      await next('ready')
      writeAtomic(certFile, JSON.stringify(remote.getCertificate()))
    },
    key: async (name) => {
      if (!Object.hasOwn(KEYS, name)) throw new Error(`${name} is not a TV button`)
      await whenLive()
      remote.sendKey(RemoteKeyCode[KEYS[name]])
    },
    app: async (name) => {
      if (!Object.hasOwn(apps, name)) throw new Error(`${name} is not a TV app`)
      await whenLive()
      remote.sendAppLink(apps[name])
    },
  }
}

module.exports = { createTv }
