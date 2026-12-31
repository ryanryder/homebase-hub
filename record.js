const { RingApi } = require('ring-client-api')
const fs = require('fs')
const path = require('path')
const { createApp } = require('./server')
const { createPush } = require('./push')
const { analyzeClip } = require('./tags')
const { createHistory } = require('./history')
const { createVacuums } = require('./vacuum')
const { createTv } = require('./tv')
const { createWeather } = require('./weather')
const { createCalendar } = require('./calendar')
const { repairInPlace } = require('./media')
const { createRecorder } = require('./recorder')
const { writeAtomic } = require('./files')

const TOKEN_FILE = path.join(__dirname, 'token.txt')
const OUT_DIR = path.join(__dirname, 'clips')

async function main() {
  // config.json: { host, port, vacuum?, tv?, weather?, calendar? }. See config.example.json.
  const { host, port, vacuum: vacuumConfig, tv: tvConfig, weather: weatherConfig, calendar: calendarConfig } = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'))
  if (!host || !port) throw new Error('config.json needs host and port; see config.example.json')
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const ring = new RingApi({
    refreshToken: fs.readFileSync(TOKEN_FILE, 'utf8').trim(),
  })

  // Ring rotates the token on every login; persist the new one or the next run fails.
  ring.restClient.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => writeAtomic(TOKEN_FILE, newRefreshToken))

  // At Windows sign-in the network may not be up yet, so keep trying instead of exiting.
  let cameras
  for (let wait = 5000; !cameras; wait = Math.min(wait * 2, 300000)) {
    try {
      cameras = await ring.getCameras()
    } catch (e) {
      console.error(`Could not reach Ring (${e.message}); retrying in ${wait / 1000}s`)
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  console.log(`Watching: ${cameras.map((c) => c.name).join(', ')}`)
  const push = createPush(path.join(__dirname, 'push.json'), host)
  // The vacuum section ({ blid, password, ip }) is one vacuum; more can be added on the Devices page, kept in vacuums.json.
  const vacuums = createVacuums(vacuumConfig, path.join(__dirname, 'vacuums.json'), createHistory(path.join(__dirname, 'vacuum-history.json')))
  vacuums.check()
  setInterval(vacuums.check, 15 * 60 * 1000)
  // A tv section ({ host, apps? }) turns on the TV remote. Pairing writes its certificate to tv.json.
  const tv = tvConfig && createTv(tvConfig, path.join(__dirname, 'tv.json'), await import('@kud/androidtv-remote'))
  // A ZIP set from the weather card is kept in weather.json and wins over config's latitude/longitude.
  const weather = weatherConfig && createWeather(weatherConfig, path.join(__dirname, 'weather.json'))
  const calendar = calendarConfig && createCalendar(calendarConfig)
  // Localhost only: Tailscale serve is the way in from the phone.
  createApp(OUT_DIR, cameras, push, { host, vacuums, tv, weather, calendar }).listen(port, '127.0.0.1', () => console.log(`UI on http://localhost:${port}`))

  for (const camera of cameras) {
    const record = createRecorder({ camera, outDir: OUT_DIR, push, repair: repairInPlace, analyze: (name) => analyzeClip(OUT_DIR, name, camera.id) })
    camera.onMotionDetected.subscribe((motion) => motion && record('motion'))
    camera.onDoorbellPressed.subscribe(() => record('ding'))
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
