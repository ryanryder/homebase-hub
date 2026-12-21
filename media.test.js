const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')
const ffmpeg = require('ffmpeg-for-homebridge')
const { repairInPlace } = require('./media')

// ffmpeg complaints while decoding the whole file: a browser player stops at the first real one.
const problems = (file) =>
  spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' }).stderr.split('\n').filter(Boolean).length

function boxOrder(file) {
  const data = fs.readFileSync(file)
  const names = []
  for (let pos = 0; pos + 8 <= data.length; ) {
    names.push(data.toString('latin1', pos + 4, pos + 8))
    pos += data.readUInt32BE(pos) || data.length
  }
  return names
}

test('repairs damaged video and moves the index to the front', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'))
  const file = path.join(dir, 'clip.mp4')
  execFileSync(ffmpeg, ['-f', 'lavfi', '-i', 'testsrc=d=3:s=320x180:r=24', '-c:v', 'libx264', file], { stdio: 'ignore' })
  const data = fs.readFileSync(file)
  for (let i = 0; i < 400; i++) data[Math.floor(data.length * 0.3) + i] ^= 0xff
  fs.writeFileSync(file, data)

  assert.ok(boxOrder(file).indexOf('moov') > boxOrder(file).indexOf('mdat'), 'index starts at the end')
  assert.ok(problems(file) > 0, 'damaged clip has decode problems')

  await repairInPlace(file)

  assert.strictEqual(problems(file), 0)
  assert.ok(boxOrder(file).indexOf('moov') < boxOrder(file).indexOf('mdat'), 'index is at the front')
  assert.deepStrictEqual(fs.readdirSync(dir), ['clip.mp4'])
  fs.rmSync(dir, { recursive: true, force: true })
})
