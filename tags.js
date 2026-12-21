const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const { writeAtomic } = require('./files')

const PYTHON = path.join(__dirname, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']))

// clips/tags.json: { "<clip>.mp4": { detected: { label: confidence }, corrected?: [labels] } }
const tagsFile = (dir) => path.join(dir, 'tags.json')

const readTags = (dir) => (fs.existsSync(tagsFile(dir)) ? JSON.parse(fs.readFileSync(tagsFile(dir), 'utf8')) : {})

function updateTags(dir, name, fields) {
  const all = readTags(dir)
  all[name] = { ...all[name], ...fields }
  writeAtomic(tagsFile(dir), JSON.stringify(all))
}

function removeTags(dir, name) {
  const all = readTags(dir)
  delete all[name]
  writeAtomic(tagsFile(dir), JSON.stringify(all))
}

// clips/boxes/<clip>.json: { seen: what the model saw once a second, as analyze.py's samples, fps: to find those frames,
// drawn: { <frame index>: [{ label, box: [x1, y1, x2, y2] }] } }, the boxes you drew, for training the model later.
const boxesFile = (dir, name) => path.join(dir, 'boxes', `${name}.json`)

// Clips analyzed before boxes were kept fall back to what score.py saw, if you labeled them.
function readBoxes(dir, name) {
  if (fs.existsSync(boxesFile(dir, name))) return { drawn: {}, ...JSON.parse(fs.readFileSync(boxesFile(dir, name), 'utf8')) }
  const cache = path.join(dir, 'score-cache.json')
  const scored = fs.existsSync(cache) ? JSON.parse(fs.readFileSync(cache, 'utf8')) : { clips: {} }
  return { seen: scored.clips[name] ?? [], fps: scored.fps?.[name], drawn: {} }
}

function updateBoxes(dir, name, fields) {
  fs.mkdirSync(path.join(dir, 'boxes'), { recursive: true })
  writeAtomic(boxesFile(dir, name), JSON.stringify({ ...readBoxes(dir, name), ...fields }))
}

const removeBoxes = (dir, name) => fs.rmSync(boxesFile(dir, name), { force: true })

// What the user corrected it to, else what the detector found.
const labelsOf = (entry) => entry?.corrected ?? Object.keys(entry?.detected ?? {})

// clips/porch-<camera id>.json: package boxes at the end of that camera's latest clip, so its next clip can tell which
// packages are new.
const porchFile = (dir, camera) => path.join(dir, `porch-${camera}.json`)

// A run past its time limit is killed (a stalled model download, say), so the analysis queue behind it moves on.
const runProcess = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => execFile(file, args, { timeout: timeoutMs }, (err, stdout) => (err ? reject(err) : resolve(stdout))))

// Detection is an optional add-on (see README): without its .venv, clips are kept but not analyzed.
const python = fs.existsSync(PYTHON) ? (script, timeoutMs, ...args) => runProcess(PYTHON, [path.join(__dirname, script), ...args], timeoutMs) : null
if (!python) console.log('Detection is off: no .venv found (see README)')
// One clip takes well under a minute; the first also downloads the model. A tune after adding a label re-runs the model
// on every labeled clip, so it gets far longer.
const ANALYZE_MS = 10 * 60 * 1000
const TUNE_MS = 2 * 60 * 60 * 1000
const runAnalyzer = python && ((clip, thumb, porch) => python('analyze.py', ANALYZE_MS, clip, thumb, ...(fs.existsSync(porch) ? [porch] : [])))
const runTuner = python && ((dir) => python('score.py', TUNE_MS, dir, '--tune'))

// Each run loads the whole model, so analysis and tuning run one at a time.
let queue = Promise.resolve()
const enqueue = (fn) => {
  const result = queue.then(fn)
  queue = result.catch(() => {})
  return result
}

const analyzeClip = (dir, name, camera, run = runAnalyzer) =>
  run ? enqueue(() => analyzeNow(dir, name, camera, run)) : Promise.resolve([])

// Re-tunes the detector's cutoffs to your labels (score.py). Corrections made while a tune waits are covered by it.
let waitingTune = null
const tuneDetector = (dir, run = runTuner) => {
  if (!run) return Promise.resolve()
  waitingTune ??= enqueue(() => {
    waitingTune = null
    return run(dir)
  })
  return waitingTune
}

// Also writes the best frame to thumbs/<name>.jpg so the clip shows what was found.
async function analyzeNow(dir, name, camera, run) {
  const thumb = path.join(dir, 'thumbs', `${name}.jpg`)
  fs.mkdirSync(path.dirname(thumb), { recursive: true })
  const result = JSON.parse(await run(path.join(dir, name), thumb, porchFile(dir, camera)))
  updateTags(dir, name, { detected: result.labels })
  updateBoxes(dir, name, { seen: result.seen, fps: result.fps })
  writeAtomic(porchFile(dir, camera), JSON.stringify(result.packages))
  return Object.keys(result.labels)
}

// ['raccoon', 'car'] -> 'Raccoon and car'
function describeLabels(labels) {
  const text = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels[0]
  return text[0].toUpperCase() + text.slice(1)
}

module.exports = { analyzeClip, describeLabels, labelsOf, readBoxes, readTags, removeBoxes, removeTags, runProcess, tuneDetector, updateBoxes, updateTags }
