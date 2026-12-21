const fs = require('fs')

// Writes to a temp file, then renames it over the old one, so a crash mid-write leaves the old file whole instead of a
// truncated one that would no longer parse.
function writeAtomic(file, text) {
  fs.writeFileSync(`${file}.tmp`, text)
  fs.renameSync(`${file}.tmp`, file)
}

module.exports = { writeAtomic }
