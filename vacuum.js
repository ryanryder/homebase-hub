const dorita980 = require('dorita980')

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

module.exports = { createVacuum }
