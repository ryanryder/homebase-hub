const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createHistory } = require('./history')
const { createVacuum, createVacuums } = require('./vacuum')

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
  bbmssn: { nMssnOk: 562, nMssnF: 329, nMssnC: 123 },
  bbpause: { pauses: [46, 46, 0, 18] },
  runtimeStats: { hr: 841, min: 47, sqft: 1812 },
  batInfo: { cCount: 734 },
  cleanMissionStatus: { phase: 'run', cycle: 'quick', mssnM: 0, mssnStrtTm: 1793000000, initiator: 'schedule', error: 0, nMssn: 997 },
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
    mission: { startedAt: 1793000000, initiator: 'schedule', cycle: 'quick' },
    error: 0,
    schedule: [{ days: [1, 3], hour: 8, min: 30 }],
    cleans: { finished: 562, failed: 329, cancelled: 123 },
    problems: [46, 46, 18],
    lifetime: { minutes: 50507, area: 181200, batteryCycles: 734, dockEmpties: 1033, stuck: 385, dirtDetections: 15 },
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

test('an older robot keeps its run time and schedule in other fields', async () => {
  const older = {
    batPct: 50,
    cleanMissionStatus: { phase: 'charge' },
    bbrun: { hr: 615, min: 25, sqft: 0 },
    cleanSchedule: { cycle: ['start', 'none', 'start', 'none', 'start', 'none', 'start'], h: [12, 12, 18, 12, 18, 12, 12], m: [0, 0, 0, 0, 0, 0, 0] },
  }
  const status = await createVacuum(config, fakeLocal(older, [])).status()
  assert.strictEqual(status.lifetime.minutes, 36925)
  assert.deepStrictEqual(status.schedule, [
    { days: [0, 6], hour: 12, min: 0 },
    { days: [2, 4], hour: 18, min: 0 },
  ])
})

test('commands run once and disconnect', async () => {
  const log = []
  const vacuum = createVacuum({ ...config, firmware: 3 }, fakeLocal({}, log))
  await vacuum.command('start')
  await vacuum.command('dock')
  assert.deepStrictEqual(log.map((l) => l[0]), ['connect to', 'start', 'end', 'connect to', 'dock', 'end'])
  assert.strictEqual(log[0][3], 3)
})

test('requests to one robot wait their turn, even after one fails, since it takes a single connection', async () => {
  const log = []
  const Local = fakeLocal(FULL, log)
  Local.prototype.start = async () => { throw new Error('refused') }
  const [failed, ...rest] = await Promise.allSettled([
    createVacuum(config, Local).command('start'),
    createVacuum(config, Local).status(),
    createVacuum(config, Local).command('dock'),
  ])
  assert.match(failed.reason.message, /refused/)
  assert.deepStrictEqual(rest.map((r) => r.status), ['fulfilled', 'fulfilled'])
  assert.deepStrictEqual(log.map((l) => l[0]), ['connect to', 'end', 'connect to', 'state', 'end', 'connect to', 'dock', 'end'])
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

// A vacuums.json in a fresh folder, an iRobot account, and robots that answer unless their password is "wrong".
function hub(t, config, robots, addresses, pastCleans = async () => []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vacuums-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'vacuums.json')
  const make = ({ blid, ip, password }) => ({
    status: async () => { if (password === 'wrong') throw new Error('The vacuum did not answer'); return { blid, ip, cleans: { finished: 1, failed: 0, cancelled: 0 } } },
  })
  const signIn = async (email, password) => { assert.deepStrictEqual([email, password], ['me@example.com', 'secret']); return { robots, pastCleans } }
  const history = createHistory(path.join(dir, 'history.json'))
  return { file, history, open: () => createVacuums(config, file, history, { make, signIn, findRobots: async () => addresses }) }
}
const login = { email: 'me@example.com', password: 'secret' }

test('signing in adds the account\'s robots next to the one in config, and they are there after a restart', async (t) => {
  const account = [{ blid: 'B1', name: 'Rosie', password: 'p' }, { blid: 'B2', name: 'Winky', password: 'p2' }]
  const { file, open } = hub(t, config, account, { B1: '192.0.2.5', B2: '192.0.2.6' })
  const vacuums = open()
  assert.deepStrictEqual(vacuums.names(), ['Vacuum'])
  assert.deepStrictEqual(await vacuums.add(login), { added: ['Winky'], imported: 0, failed: [] })
  for (const v of [vacuums, open()]) {
    assert.deepStrictEqual(v.names(), ['Vacuum', 'Winky'])
    assert.strictEqual((await v.get('0').status()).ip, '192.0.2.5')
    assert.strictEqual((await v.get('1').status()).ip, '192.0.2.6')
    assert.strictEqual(v.get('2'), undefined)
    assert.strictEqual(v.get('length'), undefined)
  }
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /secret|me@example/)
})

test('signing in again updates a robot in place', async (t) => {
  const account = [{ blid: 'B2', name: 'Winky', password: 'p' }, { blid: 'B3', name: 'Tilly', password: 'p' }]
  const addresses = { B2: '192.0.2.6', B3: '192.0.2.7' }
  const vacuums = hub(t, undefined, account, addresses).open()
  await vacuums.add(login)
  addresses.B2 = '192.0.2.8'
  await vacuums.add(login)
  assert.deepStrictEqual(vacuums.names(), ['Winky', 'Tilly'])
  assert.strictEqual((await vacuums.get('0').status()).ip, '192.0.2.8')
})

test('a robot that is not on the network or does not answer is reported, not saved', async (t) => {
  const account = [{ blid: 'B2', name: 'Winky', password: 'wrong' }, { blid: 'B3', name: 'Tilly', password: 'p' }]
  const { file, open } = hub(t, config, account, { B2: '192.0.2.6' })
  assert.deepStrictEqual(await open().add(login), {
    added: [],
    imported: 0,
    failed: ['Winky: The vacuum did not answer', 'Tilly: Not found on this network'],
  })
  assert.strictEqual(fs.existsSync(file), false)
})

test('signing in brings in past cleans for every robot that is set up, the one in config included', async (t) => {
  const robots = [{ blid: 'B1', name: 'Rosie', password: 'p' }, { blid: 'B2', name: 'Winky', password: 'p' }, { blid: 'B3', name: 'Tilly', password: 'wrong' }]
  const past = { B1: [{ at: 1, outcome: 'finished' }, { at: 2, outcome: 'failed' }] }
  const pastCleans = async (blid) => { if (!past[blid]) throw new Error('Forbidden'); return past[blid] }
  const vacuums = hub(t, config, robots, { B1: '192.0.2.5', B2: '192.0.2.6', B3: '192.0.2.7' }, pastCleans).open()
  assert.deepStrictEqual(await vacuums.add(login), {
    added: ['Winky'],
    imported: 2,
    failed: ['Tilly: The vacuum did not answer', 'Winky past cleans: Forbidden'],
  })
  assert.deepStrictEqual(vacuums.get('0').cleans(), past.B1)
  assert.deepStrictEqual(vacuums.get('1').cleans(), [])
})

test('a check logs new cleans, and one robot not answering does not stop the others', async (t) => {
  const { history, open } = hub(t, { ...config, password: 'wrong' }, [{ blid: 'B2', name: 'Winky', password: 'p' }], { B2: '192.0.2.6' })
  const vacuums = open()
  await vacuums.add(login)
  history.record('B2', { finished: 0, failed: 0, cancelled: 0 }, 1)
  await vacuums.check()
  assert.deepStrictEqual(history.of('B1'), [])
  assert.deepStrictEqual(history.of('B2').map((c) => c.outcome), ['finished'])
})
