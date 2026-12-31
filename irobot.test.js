const test = require('node:test')
const assert = require('node:assert')
const dgram = require('dgram')
const { signIn, findRobots } = require('./irobot')

const ENDPOINTS = { gigya: { api_key: 'key', datacenter_domain: 'us1.gigya.com' }, deployments: { v1: { httpBase: 'https://old.example' }, v2: { httpBase: 'https://new.example' } } }
const SESSION = { errorCode: 0, UID: 'u', UIDSignature: 's', signatureTimestamp: 't' }

// Answers the three requests in order and records them.
const cloud = (login, account, calls = []) => async (url, options) => {
  calls.push([url, options])
  return [ENDPOINTS, login, account][calls.length - 1]
}

test('signing in lists the robots on the account', async () => {
  const calls = []
  const robots = await signIn('me@example.com', 'p&ss', cloud(SESSION, { robots: { B1: { name: 'Rosie', password: ':1:x', sku: 'R1' } } }, calls))
  assert.deepStrictEqual(robots, [{ blid: 'B1', name: 'Rosie', password: ':1:x' }])
  assert.strictEqual(calls[1][0], 'https://accounts.us1.gigya.com/accounts.login')
  assert.strictEqual(calls[1][1].body.get('loginID'), 'me@example.com')
  assert.strictEqual(calls[1][1].body.get('password'), 'p&ss')
  assert.strictEqual(calls[2][0], 'https://new.example/v2/login')
  assert.deepStrictEqual(JSON.parse(calls[2][1].body).gigya, { signature: 's', timestamp: 't', uid: 'u' })
})

test('a refused sign-in says why', async () => {
  await assert.rejects(() => signIn('me@example.com', 'x', cloud({ errorCode: 403042, errorMessage: 'Invalid LoginID' })), /iRobot sign-in failed: Invalid LoginID/)
  await assert.rejects(() => signIn('me@example.com', 'x', cloud(SESSION, { errorMessage: 'Try later' })), /iRobot sign-in failed: Try later/)
  await assert.rejects(() => signIn('', ''), /Enter your iRobot email and password/)
})

test('finds the address of each robot that answers, and ignores anything else', async (t) => {
  const robot = dgram.createSocket('udp4')
  t.after(() => robot.close())
  await new Promise((resolve) => robot.bind(0, '127.0.0.1', resolve))
  robot.on('message', (message, from) => {
    if (String(message) !== 'irobotmcs') return
    for (const reply of ['not json', 'null', '{"hostname":"printer-1"}', '{"hostname":"Roomba-B1"}', '{"hostname":"iRobot-B2"}']) robot.send(reply, from.port, from.address)
  })
  assert.deepStrictEqual(await findRobots(['127.0.0.1'], robot.address().port, 300), { B1: '127.0.0.1', B2: '127.0.0.1' })
})
