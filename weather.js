const fs = require('fs')
const { cached } = require('./cached')
const { writeAtomic } = require('./files')

const getJson = async (url) => {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Weather service answered ${res.status}`)
  return res.json()
}

// Now and the next 5 days from Open-Meteo: free, no account or key. The server asks, so the page never calls out.
// `code` is the WMO weather code (0 clear ... 99 thunderstorm); the page turns it into an icon.
// The location starts as config's latitude/longitude; a ZIP set from the weather card replaces it for every screen and
// is kept in locationFile ({ zip, place, latitude, longitude }), so it survives a restart.
function createWeather({ latitude, longitude, units }, locationFile, fetchJson = getJson, ttlMs = 15 * 60 * 1000) {
  const us = units === 'us'
  let location = fs.existsSync(locationFile) ? JSON.parse(fs.readFileSync(locationFile, 'utf8')) : { latitude, longitude }

  const forecast = () =>
    cached(async () => {
      const url = new URL('https://api.open-meteo.com/v1/forecast')
      for (const [key, value] of Object.entries({
        latitude: location.latitude,
        longitude: location.longitude,
        current: 'temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min',
        temperature_unit: us ? 'fahrenheit' : 'celsius',
        wind_speed_unit: us ? 'mph' : 'kmh',
        timezone: 'auto',
        forecast_days: 5,
      }))
        url.searchParams.set(key, value)
      const { current, daily } = await fetchJson(url.href)
      return {
        place: location.place,
        units: { temperature: us ? '°F' : '°C', wind: us ? 'mph' : 'km/h' },
        now: { temperature: current.temperature_2m, humidity: current.relative_humidity_2m, code: current.weather_code, wind: current.wind_speed_10m },
        days: daily.time.map((date, i) => ({ date, code: daily.weather_code[i], high: daily.temperature_2m_max[i], low: daily.temperature_2m_min[i] })),
      }
    }, ttlMs)
  let get = forecast()

  return {
    get: () => get(),
    // Open-Meteo's geocoding (same service, no key) turns a US ZIP into a place.
    setZip: async (zip) => {
      if (!/^\d{5}$/.test(zip ?? '')) throw new Error('Enter a 5-digit US ZIP code')
      const url = new URL('https://geocoding-api.open-meteo.com/v1/search')
      for (const [key, value] of Object.entries({ name: zip, count: 1, countryCode: 'US' })) url.searchParams.set(key, value)
      const [found] = (await fetchJson(url.href)).results ?? []
      if (!found) throw new Error(`No place found for ZIP ${zip}`)
      location = { zip, place: `${found.name}, ${found.admin1}`, latitude: found.latitude, longitude: found.longitude }
      writeAtomic(locationFile, JSON.stringify(location))
      get = forecast()
    },
  }
}

module.exports = { createWeather }
