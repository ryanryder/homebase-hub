const fs = require('fs')
const { execFile } = require('child_process')
const ffmpeg = require('ffmpeg-for-homebridge')

// Re-encodes to a clean mp4. Clips saved straight off the live stream have damaged frames and out-of-order timestamps
// that make Chrome-style players stop after a moment, and their index sits at the end of the file. This rebuilds the
// video and moves the index to the front so playback starts at once.
const transcode = (input, output) =>
  new Promise((resolve, reject) =>
    execFile(ffmpeg, ['-y', '-i', input, '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', '-movflags', '+faststart', '-f', 'mp4', output], (err) =>
      err ? reject(err) : resolve()
    )
  )

async function repairInPlace(file) {
  const part = `${file}.part`
  await transcode(file, part)
  fs.renameSync(part, file)
}

module.exports = { repairInPlace, transcode }
