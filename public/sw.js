self.addEventListener('push', (e) => {
  const { title, body, tag } = e.data.json()
  e.waitUntil(self.registration.showNotification(title, { body, tag }))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  e.waitUntil(clients.openWindow('/'))
})
