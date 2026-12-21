const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const { execFileSync } = require('child_process')

// Personal details that must never be committed. Patterns are generic so this file holds none itself; the reserved
// example names and documentation IP ranges (RFC 5737) are the stand-ins to use instead. The lock file is skipped: npm
// writes it, and its only matches are package authors' public addresses.
const LEAKS = [
  ['Tailscale host', /\b[\w-]+\.[\w-]+\.ts\.net\b/g, (m) => m.includes('example')],
  ['home folder path', /[A-Za-z]:\\+Users\\+[^\\\s'"]+|\/(Users|home)\/[\w.-]+\//g, () => false],
  ['email address', /\b[\w.+-]+@[\w-]+(\.[\w-]+)*\.[a-z]{2,}\b/gi, (m) => /@(users\.noreply\.github\.com|example\.(com|org))$/.test(m)],
  ['LAN IP address', /\b(10\.\d+|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+\b/g, () => false],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, () => false],
]

test('no tracked file contains personal details', () => {
  const found = []
  for (const file of execFileSync('git', ['ls-files', ':!package-lock.json'], { cwd: __dirname, encoding: 'utf8' }).split('\n').filter(Boolean)) {
    const text = fs.readFileSync(`${__dirname}/${file}`, 'utf8')
    for (const [what, pattern, allowed] of LEAKS)
      for (const [match] of text.matchAll(pattern)) if (!allowed(match)) found.push(`${file}: ${what} "${match}"`)
  }
  assert.deepStrictEqual(found, [])
})
