const test = require('node:test')
const assert = require('node:assert')
const { createWeather } = require('./weather')

// The shape Open-Meteo answers with, trimmed to what the hub asks for.
const ANSWER = {
  current: { temperature_2m: 51.2, relative_humidity_2m: 31, weather_code: 0, wind_speed_10m: 17 },
  daily: { time: ['2026-12-21', '2026-12-22'], weather_code: [3, 71], temperature_2m_max: [51.9, 44.7], temperature_2m_min: [34.5, 31.5] },
}

test('asks Open-Meteo for now plus 5 days in US units and reshapes the answer', async () => {
  const asked = []
  const weather = createWeather({ latitude: 41.7, longitude: -72.2, units: 'us' }, async (url) => (asked.push(new URL(url)), ANSWER))
  assert.deepStrictEqual(await weather.get(), {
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
})

test('metric by default, and a second look within the cache time does not ask again', async () => {
  const asked = []
  const weather = createWeather({ latitude: 1, longitude: 2 }, async (url) => (asked.push(new URL(url)), ANSWER))
  assert.deepStrictEqual((await weather.get()).units, { temperature: '°C', wind: 'km/h' })
  await weather.get()
  assert.strictEqual(asked.length, 1)
  assert.strictEqual(asked[0].searchParams.get('temperature_unit'), 'celsius')
})
