// Remembers fn's last answer for ttlMs, so opening the page never waits on, or keeps calling, an outside service.
function cached(fn, ttlMs) {
  let at = -Infinity
  let value
  return async () => {
    if (Date.now() - at < ttlMs) return value
    value = await fn()
    at = Date.now()
    return value
  }
}

module.exports = { cached }
