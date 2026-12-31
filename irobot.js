const dgram = require('dgram')
const os = require('os')
const aws4 = require('aws4')

// iRobot's app endpoints, as dorita980's getPasswordCloud.js uses them (unofficial: iRobot can change them).
const DISCOVERY = 'https://disc-prod.iot.irobotapi.com/v1/discover/endpoints?country_code=US'
const APP_ID = 'ANDROID-C7FB240E-DF34-42D7-AE4E-A8C17079A294'

const getJson = async (url, options) => (await fetch(url, options)).json()

// The robots on an iRobot account, with the BLID and password each one takes on the local network, and pastCleans(blid).
// The email and password go to iRobot only and are never kept.
async function signIn(email, password, fetchJson = getJson) {
  if (!email || !password) throw new Error('Enter your iRobot email and password')
  const { gigya, deployments } = await fetchJson(DISCOVERY)
  const session = await fetchJson(`https://accounts.${gigya.datacenter_domain}/accounts.login`, {
    method: 'POST',
    body: new URLSearchParams({ apiKey: gigya.api_key, targetenv: 'mobile', loginID: email, password, format: 'json' }),
  })
  if (session.errorCode !== 0) throw new Error(`iRobot sign-in failed: ${session.errorMessage}`)
  const { httpBase, httpBaseAuth } = deployments[Object.keys(deployments).sort().at(-1)]
  const account = await fetchJson(`${httpBase}/v2/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      app_id: APP_ID,
      assume_robot_ownership: 0,
      gigya: { signature: session.UIDSignature, timestamp: session.signatureTimestamp, uid: session.UID },
    }),
  })
  if (!account.robots) throw new Error(`iRobot sign-in failed: ${account.errorMessage}`)

  // As the iRobot app's own history asks for it: a request signed with the short-lived keys the sign-in returned.
  const pastCleans = async (blid) => {
    const { AccessKeyId, SecretKey, SessionToken, CognitoId } = account.credentials
    const { host } = new URL(httpBaseAuth)
    const query = new URLSearchParams({ app_id: APP_ID, filterType: 'omit_quickly_canceled_not_scheduled', supportedDoneCodes: 'dndEnd,returnHomeEnd' })
    const path = `/v1/${blid}/missionhistory?${query}`
    const { headers } = aws4.sign(
      { host, path, service: 'execute-api', region: CognitoId.split(':')[0] },
      { accessKeyId: AccessKeyId, secretAccessKey: SecretKey, sessionToken: SessionToken },
    )
    const past = await fetchJson(`https://${host}${path}`, { headers })
    if (!Array.isArray(past)) throw new Error(past.message ?? past.errorMessage ?? 'iRobot sent no history')
    return past.map(({ startTime, done, done_raw: raw }) => ({ at: startTime * 1000, outcome: outcomeOf(done, raw) }))
  }

  const robots = Object.entries(account.robots).map(([blid, robot]) => ({ blid, name: robot.name, password: robot.password }))
  return { robots, pastCleans }
}

// iRobot's end codes: ok and done are finished cleans, cncl and usrEnd were stopped by a person, and the rest (stuck, bat,
// full...) ended on a problem.
const outcomeOf = (done, raw) => {
  if (raw === 'usrEnd' || done === 'cncl') return 'cancelled'
  return done === 'ok' || done === 'done' ? 'finished' : 'failed'
}

// Every address next to this PC's own, on each private network it is on.
const localHosts = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a.family === 'IPv4' && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))
    .flatMap((a) => Array.from({ length: 254 }, (_, i) => a.address.replace(/\d+$/, i + 1)))

// BLID -> IP of every robot that answers. Each address is asked directly: one broadcast found nothing on a PC with
// several network adapters. Asked twice, since UDP can drop a message.
function findRobots(hosts = localHosts(), port = 5678, waitMs = 3000) {
  return new Promise((resolve, reject) => {
    const found = {}
    const socket = dgram.createSocket('udp4')
    socket.on('error', reject)
    socket.on('message', (message, { address }) => {
      const [, blid] = /"hostname":\s*"(?:Roomba|iRobot)-(\w+)"/.exec(message) ?? []
      if (blid) found[blid] = address
    })
    // An address that cannot be reached is just not a robot.
    const ask = () => hosts.forEach((host) => socket.send('irobotmcs', port, host, () => {}))
    ask()
    setTimeout(ask, waitMs / 3)
    setTimeout(() => {
      socket.close()
      resolve(found)
    }, waitMs)
  })
}

module.exports = { signIn, findRobots }
