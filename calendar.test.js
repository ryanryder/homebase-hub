const test = require('node:test')
const assert = require('node:assert')
const { createCalendar } = require('./calendar')

// Monday 2026-12-21, noon on the east coast. The window is the 7 days from the start of that day.
const NOW = new Date('2026-12-21T17:00:00Z')

const ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:dentist',
  'SUMMARY:Dentist',
  'DTSTART:20261222T150000Z',
  'DTEND:20261222T160000Z',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:eve',
  'SUMMARY:Christmas Eve',
  'DTSTART;VALUE=DATE:20261224',
  'DTEND;VALUE=DATE:20261225',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:bus',
  'SUMMARY:Bus',
  'DTSTART:20261220T130000Z',
  'DTEND:20261220T133000Z',
  'RRULE:FREQ=DAILY;COUNT=10',
  'EXDATE:20261223T130000Z',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:later',
  'SUMMARY:New Year',
  'DTSTART;VALUE=DATE:20270101',
  'DTEND;VALUE=DATE:20270102',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

const calendar = (fetchText) => createCalendar({ url: 'https://calendar.example.com/secret.ics' }, fetchText, () => NOW)

test('lists the next 7 days in order: repeats expanded, skipped days left out, all-day events by date', async () => {
  const events = await calendar(async () => ICS).get()
  assert.deepStrictEqual(events.slice(0, 3), [
    { title: 'Bus', start: '2026-12-21T13:00:00.000Z', end: '2026-12-21T13:30:00.000Z', allDay: false },
    { title: 'Bus', start: '2026-12-22T13:00:00.000Z', end: '2026-12-22T13:30:00.000Z', allDay: false },
    { title: 'Dentist', start: '2026-12-22T15:00:00.000Z', end: '2026-12-22T16:00:00.000Z', allDay: false },
  ])
  assert.deepStrictEqual(events.find((e) => e.allDay), { title: 'Christmas Eve', start: '2026-12-24', end: '2026-12-25', allDay: true })
  const busDays = events.filter((e) => e.title === 'Bus').map((e) => e.start.slice(0, 10))
  assert.deepStrictEqual(busDays, ['2026-12-21', '2026-12-22', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'])
  assert.ok(!events.some((e) => e.title === 'New Year'))
})

test('fetches the calendar once per cache period', async () => {
  let fetched = 0
  const cal = calendar(async () => (fetched++, ICS))
  await cal.get()
  await cal.get()
  assert.strictEqual(fetched, 1)
})
