const path = require('path')
const { describeLabels } = require('./tags')

// Returns record(reason): saves one clip of the camera, then repairs, analyzes and alerts. Events that arrive while a clip
// is recording, or just after, are ignored so one visit makes one clip.
function createRecorder({ camera, outDir, push, repair, analyze, seconds = 30, stallMs = (seconds + 30) * 1000, cooldownMs = 5000 }) {
  let recording = false
  return async function record(reason) {
    if (recording) return
    recording = true
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const file = path.join(outDir, `${camera.name}_${stamp}_${reason}.mp4`)
    const name = path.basename(file)
    console.log(`${reason} on ${camera.name} -> ${file}`)
    const body = reason === 'ding' ? 'Someone rang the bell' : 'Motion detected'
    // Same tag, so the alert below replaces this one on the phone instead of stacking.
    push.notify({ title: camera.name, body, tag: name })
    let stalled
    const session = camera.streamVideo({ output: ['-t', String(seconds), file] })
    try {
      // A stalled stream must not block motion recording forever, and is stopped (even if it connects late) so it
      // does not run on in the background.
      await Promise.race([
        session.then((s) => new Promise((done) => s.onCallEnded.subscribe(done))),
        new Promise((_, reject) => (stalled = setTimeout(() => reject(new Error('Recording stalled')), stallMs))),
      ]).catch((e) => {
        session.then((s) => s.stop(), () => {})
        throw e
      })
      await repair(file).catch((e) => console.error('Repair failed:', e.message))
      analyze(name)
        .then((labels) => labels.length && push.notify({ title: `${describeLabels(labels)} at the ${camera.name.toLowerCase()}`, body, tag: name }))
        .catch((e) => console.error('Analysis failed:', e.message))
    } catch (e) {
      console.error('Recording failed:', e)
    } finally {
      clearTimeout(stalled)
    }
    setTimeout(() => (recording = false), cooldownMs)
  }
}

module.exports = { createRecorder }
