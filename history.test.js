const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createHistory } = require('./history')

function historyFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'vacuum-history.json')
}

test('a clean is logged when a robot counter goes up, and survives a restart', (t) => {
  const file = historyFile(t)
  const history = createHistory(file)
  assert.deepStrictEqual(history.of('B1'), [])
  history.record('B1', { finished: 5, failed: 2, cancelled: 1 }, 100)
  assert.deepStrictEqual(history.of('B1'), [])
  history.record('B1', { finished: 5, failed: 2, cancelled: 1 }, 200)
  history.record('B1', { finished: 6, failed: 2, cancelled: 1 }, 300)
  const reopened = createHistory(file)
  reopened.record('B1', { finished: 6, failed: 3, cancelled: 2 }, 400)
  assert.deepStrictEqual(createHistory(file).of('B1'), [
    { at: 300, outcome: 'finished' },
    { at: 400, outcome: 'failed' },
    { at: 400, outcome: 'cancelled' },
  ])
  assert.deepStrictEqual(reopened.of('B2'), [])
})

test('imported cleans replace what was logged over the same time, and importing twice changes nothing', (t) => {
  const history = createHistory(historyFile(t))
  history.record('B1', { finished: 0, failed: 0, cancelled: 0 }, 1)
  history.record('B1', { finished: 1, failed: 0, cancelled: 0 }, 50)
  history.record('B1', { finished: 2, failed: 0, cancelled: 0 }, 210)
  const past = [{ at: 300, outcome: 'failed' }, { at: 100, outcome: 'finished' }, { at: 200, outcome: 'finished' }]
  history.merge('B1', past)
  history.merge('B1', past)
  assert.deepStrictEqual(history.of('B1'), [
    { at: 50, outcome: 'finished' },
    { at: 100, outcome: 'finished' },
    { at: 200, outcome: 'finished' },
    { at: 300, outcome: 'failed' },
  ])
  history.merge('B1', [])
  assert.strictEqual(history.of('B1').length, 4)
})
