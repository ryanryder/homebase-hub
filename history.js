const fs = require('fs')
const { writeAtomic } = require('./files')

// Finished cleans per robot (by BLID), kept in `file`. A robot only keeps running totals, so a clean is logged when a
// total goes up, dated when that was noticed. Totals: { finished, failed, cancelled }.
function createHistory(file) {
  const robots = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
  const robot = (blid) => (robots[blid] ??= { cleans: [] })
  const save = () => writeAtomic(file, JSON.stringify(robots))

  return {
    of: (blid) => robots[blid]?.cleans ?? [],
    record: (blid, totals, at = Date.now()) => {
      const log = robot(blid)
      for (const [outcome, total] of Object.entries(log.totals ? totals : {}))
        for (let n = log.totals[outcome]; n < total; n++) log.cleans.push({ at, outcome })
      log.totals = totals
      save()
    },
    // iRobot's own list has the real start times, so it replaces what was logged here since its oldest clean.
    merge: (blid, past) => {
      const log = robot(blid)
      const oldest = Math.min(...past.map(({ at }) => at))
      log.cleans = [...log.cleans.filter(({ at }) => at < oldest), ...past].sort((a, b) => a.at - b.at)
      save()
    },
  }
}

module.exports = { createHistory }
