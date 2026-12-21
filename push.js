const fs = require('fs')
const webpush = require('web-push')
const { writeAtomic } = require('./files')

// Keys and subscriptions live in one file so the same keys survive restarts.
function createPush(file, host, send = webpush.sendNotification) {
  const state = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : { vapid: webpush.generateVAPIDKeys(), subscriptions: [] }
  const save = () => writeAtomic(file, JSON.stringify(state))
  save()

  return {
    publicKey: state.vapid.publicKey,
    add(subscription) {
      if (state.subscriptions.some((s) => s.endpoint === subscription.endpoint)) return
      state.subscriptions.push(subscription)
      save()
    },
    async notify(payload) {
      const options = { vapidDetails: { subject: `https://${host}`, ...state.vapid } }
      const gone = new Set()
      await Promise.all(
        state.subscriptions.map((s) =>
          send(s, JSON.stringify(payload), options).catch((e) => {
            if (e.statusCode === 404 || e.statusCode === 410) gone.add(s.endpoint)
            else console.error('Push failed:', e.message)
          })
        )
      )
      if (gone.size) {
        state.subscriptions = state.subscriptions.filter((s) => !gone.has(s.endpoint))
        save()
      }
    },
  }
}

module.exports = { createPush }
