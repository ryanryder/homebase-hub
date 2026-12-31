const fs = require('fs')
const dorita980 = require('dorita980')
const { writeAtomic } = require('./files')
const irobot = require('./irobot')

const ACTIONS = ['start', 'pause', 'resume', 'stop', 'dock', 'find']

// One short-lived connection per request: the robot accepts a single local connection, so holding one open all day
// would lock out everything else (the iRobot app's local features included).
function createVacuum({ blid, password, ip, firmware = 2, favorite }, Local = dorita980.Local, timeoutMs = 15000) {
  const withRobot = (fn) =>
    new Promise((resolve, reject) => {
      const robot = new Local(blid, password, ip, firmware)
      const timer = setTimeout(() => {
        robot.end()
        reject(new Error('The vacuum did not answer'))
      }, timeoutMs)
      robot.on('connect', async () => {
        try {
          resolve(await fn(robot))
        } catch (e) {
          reject(e)
        } finally {
          clearTimeout(timer)
          robot.end()
        }
      })
    })

  return {
    status: () =>
      withRobot(async (robot) => {
        const state = await robot.getRobotState(['batPct', 'cleanMissionStatus', 'bin', 'signal', 'bbrun'])
        const mission = state.cleanMissionStatus
        const lifetime = state.bbrun ?? {}
        return {
          name: state.name,
          battery: state.batPct,
          phase: mission.phase,
          bin: state.bin && { present: state.bin.present, full: state.bin.full },
          signal: state.signal?.rssi,
          mission: { minutes: mission.mssnM, startedAt: mission.mssnStrtTm, initiator: mission.initiator, cycle: mission.cycle },
          error: mission.error,
          schedule: (state.cleanSchedule2 ?? []).filter((s) => s.enabled).map((s) => ({ days: s.start.day, hour: s.start.hour, min: s.start.min })),
          lifetime: {
            missions: mission.nMssn,
            dockEmpties: lifetime.nEvacs,
            stuck: lifetime.nStuck,
            dirtDetections: (lifetime.nOpticalDD ?? 0) + (lifetime.nPiezoDD ?? 0),
          },
          mapsSaved: (state.pmaps ?? []).length,
          favorite: Boolean(favorite),
        }
      }),
    command: (action) => {
      // The iRobot app's favorite is a saved clean; the robot looks it up by id. It only runs the favorite when the command
      // says it came from the iRobot app (initiator rmtApp); sent as localApp the robot began a cycle "none" mission.
      if (action === 'favorite' && favorite) return withRobot((robot) => robot.cleanRoom({ favorite_id: favorite, initiator: 'rmtApp' }))
      if (!ACTIONS.includes(action)) return Promise.reject(new Error(`${action} is not allowed`))
      return withRobot((robot) => robot[action]())
    },
  }
}

// Every vacuum: the one in config.json (if any), then those added in the app, which are kept in `file` with their
// passwords. A vacuum's id is its place in that list.
function createVacuums(config, file, { make = createVacuum, signIn = irobot.signIn, findRobots = irobot.findRobots } = {}) {
  let added = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
  const all = () => (config ? [config, ...added] : added)

  return {
    names: () => all().map(({ name }) => name ?? 'Vacuum'),
    get: (id) => {
      const settings = all().find((_, i) => String(i) === id)
      return settings && make(settings)
    },
    // Signs in to iRobot and adds every robot on the account that is on this network. One is saved only once it answers;
    // signing in again (a new IP or password) updates it in place.
    add: async ({ email, password } = {}) => {
      const robots = (await signIn(email, password)).filter(({ blid }) => blid !== config?.blid)
      const addresses = await findRobots()
      const tried = await Promise.all(
        robots.map(async (robot) => {
          const entry = { ...robot, ip: addresses[robot.blid] }
          try {
            if (!entry.ip) throw new Error('Not found on this network')
            await make(entry).status()
            return { entry }
          } catch (e) {
            return { failed: `${robot.name}: ${e.message}` }
          }
        }),
      )
      const entries = tried.flatMap(({ entry }) => entry ?? [])
      const next = [...added]
      for (const entry of entries) {
        const known = next.findIndex((v) => v.blid === entry.blid)
        next.splice(known < 0 ? next.length : known, 1, entry)
      }
      if (entries.length) writeAtomic(file, JSON.stringify(next))
      added = next
      return { added: entries.map(({ name }) => name), failed: tried.flatMap(({ failed }) => failed ?? []) }
    },
  }
}

module.exports = { createVacuum, createVacuums }
