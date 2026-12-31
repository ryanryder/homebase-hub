const test = require('node:test')
const assert = require('node:assert')
const dgram = require('dgram')
const { signIn, findRobots } = require('./irobot')

const ENDPOINTS = { gigya: { api_key: 'key', datacenter_domain: 'us1.gigya.com' }, deployments: { v1: { httpBase: 'https://old.example' }, v2: { httpBase: 'https://new.example', httpBaseAuth: 'https://auth.example' } } }
const SESSION = { errorCode: 0, UID: 'u', UIDSignature: 's', signatureTimestamp: 't' }

// Answers the requests in order and records them.
const cloud = (login, account, calls = [], past) => async (url, options) => {
  calls.push([url, options])
  return [ENDPOINTS, login, account, past][calls.length - 1]
}

test('signing in lists the robots on the account', async () => {
  const calls = []
  const { robots } = await signIn('me@example.com', 'p&ss', cloud(SESSION, { robots: { B1: { name: 'Rosie', password: ':1:x', sku: 'R1' } } }, calls))
  assert.deepStrictEqual(robots, [{ blid: 'B1', name: 'Rosie', password: ':1:x' }])
  assert.strictEqual(calls[1][0], 'https://accounts.us1.gigya.com/accounts.login')
  assert.strictEqual(calls[1][1].body.get('loginID'), 'me@example.com')
  assert.strictEqual(calls[1][1].body.get('password'), 'p&ss')
  assert.strictEqual(calls[2][0], 'https://new.example/v2/login')
  assert.deepStrictEqual(JSON.parse(calls[2][1].body).gigya, { signature: 's', timestamp: 't', uid: 'u' })
})

test('past cleans come from the account, with an outcome each', async () => {
  const calls = []
  const account = { robots: {}, credentials: { AccessKeyId: 'AK', SecretKey: 'SK', SessionToken: 'ST', CognitoId: 'us-east-1:abc' } }
  const past = [
    { startTime: 10, done: 'ok' },
    { startTime: 20, done: 'done' },
    { startTime: 30, done: 'cncl', done_raw: 'usrEnd' },
    { startTime: 40, done: 'stuck', pauseId: 17 },
    { startTime: 50, done: 'bat' },
  ]
  const { pastCleans } = await signIn('me@example.com', 'p', cloud(SESSION, account, calls, past))
  assert.deepStrictEqual(await pastCleans('B1'), [
    { at: 10000, outcome: 'finished' },
    { at: 20000, outcome: 'finished' },
    { at: 30000, outcome: 'cancelled' },
    { at: 40000, outcome: 'failed' },
    { at: 50000, outcome: 'failed' },
  ])
  const [url, { headers }] = calls[3]
  assert.match(url, /^https:\/\/auth\.example\/v1\/B1\/missionhistory\?/)
  assert.match(headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/us-east-1\/execute-api\/aws4_request/)
})

test('a refused history request says why', async () => {
  const account = { robots: {}, credentials: { AccessKeyId: 'AK', SecretKey: 'SK', SessionToken: 'ST', CognitoId: 'us-east-1:abc' } }
  const { pastCleans } = await signIn('me@example.com', 'p', cloud(SESSION, account, [], { message: 'Forbidden' }))
  await assert.rejects(() => pastCleans('B1'), /Forbidden/)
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
