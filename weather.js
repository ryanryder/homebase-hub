const { cached } = require('./cached')

const getJson = async (url) => {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Weather service answered ${res.status}`)
  return res.json()
}

// Now and the next 5 days from Open-Meteo: free, no account or key. The server asks, so the page never calls out.
// `code` is the WMO weather code (0 clear ... 99 thunderstorm); the page turns it into an icon.
function createWeather({ latitude, longitude, units }, fetchJson = getJson, ttlMs = 15 * 60 * 1000) {
  const us = units === 'us'
  const url = new URL('https://api.open-meteo.com/v1/forecast')
  for (const [key, value] of Object.entries({
    latitude,
    longitude,
    current: 'temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min',
    temperature_unit: us ? 'fahrenheit' : 'celsius',
    wind_speed_unit: us ? 'mph' : 'kmh',
    timezone: 'auto',
    forecast_days: 5,
  }))
    url.searchParams.set(key, value)

  return {
    get: cached(async () => {
      const { current, daily } = await fetchJson(url.href)
      return {
        units: { temperature: us ? '°F' : '°C', wind: us ? 'mph' : 'km/h' },
        now: { temperature: current.temperature_2m, humidity: current.relative_humidity_2m, code: current.weather_code, wind: current.wind_speed_10m },
        days: daily.time.map((date, i) => ({ date, code: daily.weather_code[i], high: daily.temperature_2m_max[i], low: daily.temperature_2m_min[i] })),
      }
    }, ttlMs),
  }
}

module.exports = { createWeather }
