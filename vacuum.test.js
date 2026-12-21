const test = require('node:test')
const assert = require('node:assert')
const { createVacuum } = require('./vacuum')

// A stand-in for dorita980.Local: connects on the next tick and records what was asked of it.
function fakeLocal(state, log) {
  return class {
    constructor(blid, password, ip, firmware) {
      log.push(['connect to', blid, ip, firmware])
      this.handlers = {}
      setImmediate(() => this.handlers.connect?.())
    }
    on(event, fn) { this.handlers[event] = fn }
    end() { log.push(['end']) }
    async getRobotState(fields) { log.push(['state', fields]); return state }
    async start() { log.push(['start']) }
    async dock() { log.push(['dock']) }
    async cleanRoom(args) { log.push(['cleanRoom', args]) }
  }
}

const config = { blid: 'B1', password: 'p', ip: '192.0.2.5' }

const FULL = {
  name: 'Rosie',
  batPct: 87,
  bin: { present: true, full: false },
  signal: { rssi: -56 },
  cleanMissionStatus: { phase: 'run', cycle: 'quick', mssnM: 12, mssnStrtTm: 1793000000, initiator: 'schedule', error: 0, nMssn: 997 },
  bbrun: { nEvacs: 1033, nStuck: 385, nOpticalDD: 12, nPiezoDD: 3 },
  cleanSchedule2: [
    { enabled: true, start: { day: [1, 3], hour: 8, min: 30 } },
    { enabled: false, start: { day: [0], hour: 9, min: 0 } },
  ],
  pmaps: [{ a: 'x' }, { b: 'y' }],
}

test('status reads the robot state, then disconnects', async () => {
  const log = []
  const vacuum = createVacuum(config, fakeLocal(FULL, log))
  assert.deepStrictEqual(await vacuum.status(), {
    name: 'Rosie',
    battery: 87,
    phase: 'run',
    bin: { present: true, full: false },
    signal: -56,
    mission: { minutes: 12, startedAt: 1793000000, initiator: 'schedule', cycle: 'quick' },
    error: 0,
    schedule: [{ days: [1, 3], hour: 8, min: 30 }],
    lifetime: { missions: 997, dockEmpties: 1033, stuck: 385, dirtDetections: 15 },
    mapsSaved: 2,
    favorite: false,
  })
  assert.deepStrictEqual(log.map((l) => l[0]), ['connect to', 'state', 'end'])
  assert.deepStrictEqual(log[0], ['connect to', 'B1', '192.0.2.5', 2])
})

test('status copes with a robot that reports only the basics', async () => {
  const vacuum = createVacuum(config, fakeLocal({ batPct: 50, cleanMissionStatus: { phase: 'charge' } }, []))
  const status = await vacuum.status()
  assert.strictEqual(status.battery, 50)
  assert.strictEqual(status.phase, 'charge')
  assert.deepStrictEqual(status.schedule, [])
  assert.strictEqual(status.mapsSaved, 0)
})

test('commands run once and disconnect', async () => {
  const log = []
  const vacuum = createVacuum({ ...config, firmware: 3 }, fakeLocal({}, log))
  await vacuum.command('start')
  await vacuum.command('dock')
  assert.deepStrictEqual(log.map((l) => l[0]), ['connect to', 'start', 'end', 'connect to', 'dock', 'end'])
  assert.strictEqual(log[0][3], 3)
})

test('refuses commands that are not on the list', async () => {
  const vacuum = createVacuum(config, fakeLocal({}, []))
  await assert.rejects(() => vacuum.command('setWeek'), /not allowed/)
})

test('the favorite starts the clean saved in the iRobot app, only when one is set up', async () => {
  const log = []
  const vacuum = createVacuum({ ...config, favorite: 'fav123' }, fakeLocal(FULL, log))
  await vacuum.command('favorite')
  assert.deepStrictEqual(log.filter((l) => l[0] === 'cleanRoom'), [['cleanRoom', { favorite_id: 'fav123', initiator: 'rmtApp' }]])
  assert.strictEqual((await vacuum.status()).favorite, true)
  const bare = createVacuum(config, fakeLocal(FULL, []))
  assert.strictEqual((await bare.status()).favorite, false)
  await assert.rejects(() => bare.command('favorite'), /not allowed/)
})

test('gives up when the robot never answers', async () => {
  class Silent { on() {} end() {} }
  const vacuum = createVacuum(config, Silent, 20)
  await assert.rejects(() => vacuum.status(), /did not answer/)
})
