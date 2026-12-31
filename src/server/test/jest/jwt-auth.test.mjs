import { generateKeyPairSync } from 'crypto'
import http from 'http'
import { jest } from '@jest/globals'
import jwt from 'jsonwebtoken'

const ISSUER = 'sso.example.com'
const newPair = () => generateKeyPairSync('rsa', { modulusLength: 2048 })
const current = newPair()
const next = newPair()
const unknown = newPair()

const toJwk = (pair, kid) => ({ ...pair.publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' })
const toBare = pair => pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const sign = (pair, kid, claims = {}) => jwt.sign({ sub: 'user', iss: ISSUER, ...claims }, pair.privateKey, {
  algorithm: 'RS256',
  ...(kid && { keyid: kid })
})

let server
let url
let served
let status
let hits

async function loadAuth (env) {
  jest.resetModules()
  for (const name of ['PUBLIC_KEY', 'EGHT_PUBLIC_KEY', 'EGHT_JWKS_URL', 'EGHT_ISSUER']) {
    process.env[`RTCSTATS_JWT_${name}`] = ''
  }
  Object.assign(process.env, env)

  return (await import('../../jwt-auth.mjs')).default
}

async function statusFor (auth, token) {
  const res = { code: 200, status (code) { this.code = code; return this }, json () {} }

  await auth({ headers: { authorization: `Bearer ${token}` } }, res, () => {})

  return res.code
}

beforeAll(done => {
  server = http.createServer((req, res) => {
    hits++
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ keys: served }))
  }).listen(0, '127.0.0.1', () => {
    url = `http://127.0.0.1:${server.address().port}/certs`
    done()
  })
})

afterAll(done => { server.close(done) })

beforeEach(() => {
  served = [toJwk(current, '1'), toJwk(next, '2')]
  status = 200
  hits = 0
})

afterEach(() => { jest.restoreAllMocks() })

const jwksEnv = extra => ({ RTCSTATS_JWT_EGHT_JWKS_URL: url, RTCSTATS_JWT_EGHT_ISSUER: ISSUER, ...extra })

test('static key only: accepts its own token and rejects others', async () => {
  const auth = await loadAuth({ RTCSTATS_JWT_EGHT_PUBLIC_KEY: toBare(current) })

  expect(await statusFor(auth, sign(current, '1'))).toBe(200)
  expect(await statusFor(auth, sign(next, '2'))).toBe(401)
  expect(hits).toBe(0)
})

test('selects the key by kid and fetches the key set once', async () => {
  const auth = await loadAuth(jwksEnv())

  expect(await statusFor(auth, sign(current, '1'))).toBe(200)
  expect(await statusFor(auth, sign(next, '2'))).toBe(200)
  expect(hits).toBe(1)
})

test('rejects a token signed with a key other than the one its kid names', async () => {
  const auth = await loadAuth(jwksEnv())

  expect(await statusFor(auth, sign(unknown, '1'))).toBe(401)
})

test('rejects an unknown kid without a refetch inside the refresh interval, even with a static key', async () => {
  const auth = await loadAuth(jwksEnv({ RTCSTATS_JWT_EGHT_PUBLIC_KEY: toBare(unknown) }))

  await statusFor(auth, sign(current, '1'))
  expect(await statusFor(auth, sign(unknown, '9'))).toBe(401)
  expect(hits).toBe(1)
})

test('picks up a new key after the refresh interval', async () => {
  const auth = await loadAuth(jwksEnv())
  const start = Date.now()

  await statusFor(auth, sign(current, '1'))
  served = [toJwk(unknown, '3')]
  jest.spyOn(Date, 'now').mockReturnValue(start + 31 * 1000)
  expect(await statusFor(auth, sign(unknown, '3'))).toBe(200)
})

test('keeps the last good keys when a refresh fails', async () => {
  const auth = await loadAuth(jwksEnv())
  const start = Date.now()

  await statusFor(auth, sign(current, '1'))
  status = 503
  jest.spyOn(Date, 'now').mockReturnValue(start + 2 * 60 * 60 * 1000)
  expect(await statusFor(auth, jwt.sign({ iss: ISSUER }, current.privateKey, { algorithm: 'RS256', keyid: '1' }))).toBe(200)
  expect(hits).toBe(2)
})

test('uses the static key until the first load succeeds, and for a token without a kid', async () => {
  status = 503
  const auth = await loadAuth(jwksEnv({ RTCSTATS_JWT_EGHT_PUBLIC_KEY: toBare(current) }))

  expect(await statusFor(auth, sign(current, '1'))).toBe(200)
  expect(await statusFor(auth, sign(current))).toBe(200)
  expect(await statusFor(auth, sign(next, '2'))).toBe(401)
})

test('rejects another issuer, an expired token and an HMAC token', async () => {
  const auth = await loadAuth(jwksEnv())

  expect(await statusFor(auth, sign(current, '1', { iss: `https://${ISSUER}` }))).toBe(401)
  expect(await statusFor(auth, sign(current, '1', { exp: 1 }))).toBe(401)
  expect(await statusFor(auth, jwt.sign({ iss: ISSUER }, toBare(current), { algorithm: 'HS256', keyid: '1' }))).toBe(401)
})

test('refuses to start with a JWKS URL and no issuer', async () => {
  await expect(loadAuth({ RTCSTATS_JWT_EGHT_JWKS_URL: url })).rejects.toThrow('RTCSTATS_JWT_EGHT_ISSUER')
})
