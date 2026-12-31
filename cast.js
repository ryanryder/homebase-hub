const tls = require('tls')

const CONNECTION = 'urn:x-cast:com.google.cast.tp.connection'
const RECEIVER = 'urn:x-cast:com.google.cast.receiver'
const MEDIA = 'urn:x-cast:com.google.cast.media'

const varint = (n) => (n < 128 ? [n] : [(n & 127) | 128, ...varint(n >> 7)])
const field = (number, text) => Buffer.concat([Buffer.from([(number << 3) | 2, ...varint(Buffer.byteLength(text))]), Buffer.from(text)])

// A Cast message: 4 bytes of length, then protobuf with sender (2), target (3), namespace (4) and JSON (6).
function encode(target, namespace, data) {
  const body = Buffer.concat([Buffer.from([8, 0]), field(2, 'sender-0'), field(3, target), field(4, namespace), Buffer.from([40, 0]), field(6, JSON.stringify(data))])
  const size = Buffer.alloc(4)
  size.writeUInt32BE(body.length)
  return Buffer.concat([size, body])
}

// The JSON of a message; its other fields are skipped.
function decode(body) {
  let at = 0
  const number = () => {
    let n = 0
    for (let shift = 0; ; shift += 7) {
      const byte = body[at++]
      n |= (byte & 127) << shift
      if (byte < 128) return n
    }
  }
  while (at < body.length) {
    const tag = number()
    const value = number()
    if ((tag & 7) !== 2) continue
    if (tag >> 3 === 6) return JSON.parse(body.toString('utf8', at, at + value))
    at += value
  }
}

// What a Google TV is playing, from its Cast service (which the remote protocol does not say): { app }, plus state,
// title, artist, position and duration if the app shares them; null when no app is open. Only reads. The TV signs its
// own certificate, so there is none to check.
function nowPlaying(host, port = 8009, waitMs = 3000) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, rejectUnauthorized: false })
    const timer = setTimeout(() => socket.destroy(new Error('The TV did not answer')), waitMs)
    const ask = (target, namespace) => {
      socket.write(encode(target, CONNECTION, { type: 'CONNECT' }))
      socket.write(encode(target, namespace, { type: 'GET_STATUS', requestId: 1 }))
    }
    const done = (playing) => {
      resolve(playing)
      socket.destroy()
    }
    let app
    const read = ({ type, status }) => {
      if (type === 'RECEIVER_STATUS' && !app) {
        const open = status.applications?.find((a) => !a.isIdleScreen)
        if (!open) return done(null)
        app = open.displayName
        if (!open.namespaces.some(({ name }) => name === MEDIA)) return done({ app })
        ask(open.transportId, MEDIA)
      }
      if (type === 'MEDIA_STATUS') {
        const [now] = status
        if (!now?.media) return done({ app })
        const { title, artist } = now.media.metadata ?? {}
        done({ app, state: now.playerState, title, artist, position: now.currentTime, duration: now.media.duration })
      }
    }
    let buffer = Buffer.alloc(0)
    socket.on('secureConnect', () => ask('receiver-0', RECEIVER))
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data])
      while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
        const end = 4 + buffer.readUInt32BE(0)
        read(decode(buffer.subarray(4, end)))
        buffer = buffer.subarray(end)
      }
    })
    socket.on('error', reject)
    socket.on('close', () => {
      clearTimeout(timer)
      reject(new Error('The TV closed the connection'))
    })
  })
}

module.exports = { nowPlaying }
