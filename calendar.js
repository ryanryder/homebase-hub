const ical = require('node-ical')
const { cached } = require('./cached')

const DAY = 24 * 60 * 60 * 1000

const getText = async (url) => {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Calendar answered ${res.status}`)
  return res.text()
}

// All-day events are calendar days, not instants: send them as YYYY-MM-DD so no time zone can move them to the day
// before (the family dashboard had exactly that bug).
const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// One calendar, read-only, from its secret iCal address (keep it in config.json: anyone with it can read the calendar).
// Repeats are expanded, with skipped and moved instances applied, over the `days` days from the start of today.
function createCalendar({ url, days = 7 }, fetchText = getText, now = () => new Date(), ttlMs = 15 * 60 * 1000) {
  return {
    get: cached(async () => {
      const from = new Date(now())
      from.setHours(0, 0, 0, 0)
      const to = new Date(from.getTime() + days * DAY)
      const parsed = ical.sync.parseICS(await fetchText(url))
      return Object.values(parsed)
        .filter((item) => item.type === 'VEVENT')
        .flatMap((event) => ical.expandRecurringEvent(event, { from, to, expandOngoing: true }))
        .filter((e) => e.start < to)
        .sort((a, b) => a.start - b.start)
        .map((e) => ({
          title: e.summary,
          start: e.isFullDay ? day(e.start) : e.start.toISOString(),
          end: e.isFullDay ? day(e.end) : e.end.toISOString(),
          allDay: e.isFullDay,
        }))
    }, ttlMs),
  }
}

module.exports = { createCalendar }
