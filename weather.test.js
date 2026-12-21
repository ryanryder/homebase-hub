const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createWeather } = require('./weather')

// The shape Open-Meteo answers with, trimmed to what the hub asks for.
const ANSWER = {
  current: { temperature_2m: 51.2, relative_humidity_2m: 31, weather_code: 0, wind_speed_10m: 17 },
  daily: { time: ['2026-12-21', '2026-12-22'], weather_code: [3, 71], temperature_2m_max: [51.9, 44.7], temperature_2m_min: [34.5, 31.5] },
}
const PLACES = {
  '03878': { results: [{ name: 'Somersworth', admin1: 'New Hampshire', latitude: 43.26175, longitude: -70.86534 }] },
  '99999': {},
}

// A stand-in for fetch: Open-Meteo's geocoding answers from PLACES, the forecast with ANSWER.
function fakeFetch(asked) {
  return async (url) => {
    const u = new URL(url)
    asked.push(u)
    return u.hostname.startsWith('geocoding') ? PLACES[u.searchParams.get('name')] : ANSWER
  }
}

function setup(config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weather-'))
  const file = path.join(dir, 'weather.json')
  const asked = []
  return { file, asked, weather: createWeather(config, file, fakeFetch(asked)), done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('asks Open-Meteo for now plus 5 days in US units and reshapes the answer', async () => {
  const { weather, asked, done } = setup({ latitude: 41.7, longitude: -72.2, units: 'us' })
  try {
    assert.deepStrictEqual(await weather.get(), {
      place: undefined,
      units: { temperature: '°F', wind: 'mph' },
      now: { temperature: 51.2, humidity: 31, code: 0, wind: 17 },
      days: [
        { date: '2026-12-21', code: 3, high: 51.9, low: 34.5 },
        { date: '2026-12-22', code: 71, high: 44.7, low: 31.5 },
      ],
    })
    const url = asked[0]
    assert.strictEqual(url.origin + url.pathname, 'https://api.open-meteo.com/v1/forecast')
    assert.strictEqual(url.searchParams.get('latitude'), '41.7')
    assert.strictEqual(url.searchParams.get('temperature_unit'), 'fahrenheit')
    assert.strictEqual(url.searchParams.get('wind_speed_unit'), 'mph')
    assert.strictEqual(url.searchParams.get('forecast_days'), '5')
  } finally {
    done()
  }
})

test('metric by default, and a second look within the cache time does not ask again', async () => {
  const { weather, asked, done } = setup({ latitude: 1, longitude: 2 })
  try {
    assert.deepStrictEqual((await weather.get()).units, { temperature: '°C', wind: 'km/h' })
    await weather.get()
    assert.strictEqual(asked.length, 1)
    assert.strictEqual(asked[0].searchParams.get('temperature_unit'), 'celsius')
  } finally {
    done()
  }
})

test('a ZIP is looked up, saved for the whole hub, and the forecast moves there at once', async () => {
  const { weather, asked, file, done } = setup({ latitude: 1, longitude: 2, units: 'us' })
  try {
    await weather.get()
    await weather.setZip('03878')
    const lookup = asked.find((u) => u.hostname.startsWith('geocoding'))
    assert.strictEqual(lookup.searchParams.get('name'), '03878')
    assert.strictEqual(lookup.searchParams.get('countryCode'), 'US')
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { zip: '03878', place: 'Somersworth, New Hampshire', latitude: 43.26175, longitude: -70.86534 })
    const w = await weather.get()
    assert.strictEqual(w.place, 'Somersworth, New Hampshire')
    assert.strictEqual(asked.at(-1).searchParams.get('latitude'), '43.26175')
  } finally {
    done()
  }
})

test('a saved ZIP is used after a restart', async () => {
  const { file, done } = setup({})
  try {
    fs.writeFileSync(file, JSON.stringify({ zip: '03878', place: 'Somersworth, New Hampshire', latitude: 43.26175, longitude: -70.86534 }))
    const asked = []
    const weather = createWeather({ latitude: 1, longitude: 2 }, file, fakeFetch(asked))
    assert.strictEqual((await weather.get()).place, 'Somersworth, New Hampshire')
    assert.strictEqual(asked[0].searchParams.get('longitude'), '-70.86534')
  } finally {
    done()
  }
})

test('refuses a ZIP that is not 5 digits or that matches no place, and keeps the old location', async () => {
  const { weather, file, done } = setup({ latitude: 1, longitude: 2 })
  try {
    for (const bad of ['3878', 'abcde', '03878-1234', undefined]) await assert.rejects(() => weather.setZip(bad), /5-digit US ZIP/)
    await assert.rejects(() => weather.setZip('99999'), /No place found for ZIP 99999/)
    assert.ok(!fs.existsSync(file))
  } finally {
    done()
  }
})
