const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { analyzeClip, describeLabels, labelsOf, readTags, removeTags, runProcess, tuneDetector, updateTags } = require('./tags')

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tags-'))

test('uses the corrected labels when present, else what was detected', () => {
  assert.deepStrictEqual(labelsOf({ detected: { raccoon: 0.6, person: 0.3 } }), ['raccoon', 'person'])
  assert.deepStrictEqual(labelsOf({ detected: { cat: 0.5 }, corrected: ['raccoon'] }), ['raccoon'])
  assert.deepStrictEqual(labelsOf({ detected: {}, corrected: [] }), [])
  assert.deepStrictEqual(labelsOf(undefined), [])
})

test('update merges fields per clip and remove drops the clip', () => {
  const dir = tmpDir()
  updateTags(dir, 'a.mp4', { detected: { cat: 0.4 } })
  updateTags(dir, 'a.mp4', { corrected: ['raccoon'] })
  assert.deepStrictEqual(readTags(dir)['a.mp4'], { detected: { cat: 0.4 }, corrected: ['raccoon'] })
  removeTags(dir, 'a.mp4')
  assert.deepStrictEqual(readTags(dir), {})
})

test('analyzing a clip stores the labels and remembers the packages on that camera\'s porch', async () => {
  const dir = tmpDir()
  const calls = []
  const run = async (clip, thumb, porch) => {
    calls.push([path.basename(clip), path.basename(thumb), fs.existsSync(porch)])
    return '{"labels": {"raccoon": 0.61}, "packages": [[1, 2, 3, 4]]}'
  }
  assert.deepStrictEqual(await analyzeClip(dir, 'Front door_x.mp4', 1, run), ['raccoon'])
  await analyzeClip(dir, 'Garage_z.mp4', 2, run)
  await analyzeClip(dir, 'Front door_y.mp4', 1, run)
  assert.deepStrictEqual(readTags(dir)['Front door_x.mp4'], { detected: { raccoon: 0.61 } })
  assert.deepStrictEqual(calls, [
    ['Front door_x.mp4', 'Front door_x.mp4.jpg', false],
    ['Garage_z.mp4', 'Garage_z.mp4.jpg', false],
    ['Front door_y.mp4', 'Front door_y.mp4.jpg', true],
  ])
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'porch-1.json'), 'utf8')), [[1, 2, 3, 4]])
})

test('without the detection add-on, a clip is kept with no labels and nothing is written', async () => {
  const dir = tmpDir()
  assert.deepStrictEqual(await analyzeClip(dir, 'a.mp4', 1, null), [])
  assert.deepStrictEqual(fs.readdirSync(dir), [])
})

test('analyzing keeps what the model saw each second for the box editor, and your boxes', async () => {
  const dir = tmpDir()
  const file = path.join(dir, 'boxes', 'a.mp4.json')
  fs.mkdirSync(path.dirname(file))
  fs.writeFileSync(file, JSON.stringify({ seen: [], drawn: { 0: [] } }))
  await analyzeClip(dir, 'a.mp4', 1, async () => '{"labels": {}, "packages": [], "seen": [[0, []]], "fps": 24.18}')
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { seen: [[0, []]], fps: 24.18, drawn: { 0: [] } })
})

test('analyzes one clip at a time, and a failure does not block the next', async () => {
  const dir = tmpDir()
  const events = []
  const run = async (clip) => {
    const name = path.basename(clip)
    events.push(`start ${name}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
    events.push(`end ${name}`)
    if (name === 'a.mp4') throw new Error('boom')
    return '{"labels": {}, "packages": []}'
  }
  const results = await Promise.allSettled(['a.mp4', 'b.mp4'].map((name) => analyzeClip(dir, name, 1, run)))
  assert.deepStrictEqual(results.map((r) => r.status), ['rejected', 'fulfilled'])
  assert.deepStrictEqual(events, ['start a.mp4', 'end a.mp4', 'start b.mp4', 'end b.mp4'])
})

test('tuning waits for analysis, and corrections made while it waits share one run', async () => {
  const dir = tmpDir()
  const events = []
  const analyzing = analyzeClip(dir, 'a.mp4', 1, async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    events.push('analyzed')
    return '{"labels": {}, "packages": []}'
  })
  const tune = async (d) => events.push(`tuned ${d === dir}`)
  await Promise.all([analyzing, tuneDetector(dir, tune), tuneDetector(dir, tune), tuneDetector(dir, tune)])
  assert.deepStrictEqual(events, ['analyzed', 'tuned true'])
  await tuneDetector(dir, tune)
  assert.deepStrictEqual(events, ['analyzed', 'tuned true', 'tuned true'])
})

test('without the detection add-on, tuning does nothing', async () => {
  assert.strictEqual(await tuneDetector(tmpDir(), null), undefined)
})

test('a run that hangs is killed at its time limit', async () => {
  const started = Date.now()
  await assert.rejects(runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], 300), (e) => e.killed)
  assert.ok(Date.now() - started < 10000)
  assert.strictEqual(await runProcess(process.execPath, ['-e', 'console.log(42)'], 10000), '42\n')
})

test('describes labels as a short phrase', () => {
  assert.strictEqual(describeLabels(['raccoon']), 'Raccoon')
  assert.strictEqual(describeLabels(['raccoon', 'car']), 'Raccoon and car')
  assert.strictEqual(describeLabels(['person', 'dog', 'car']), 'Person, dog and car')
})
