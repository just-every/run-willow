import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { harness } from './harness.mjs'

const issuer = 'http://business.localhost'
const installationId = 'willow-owner-proof'
const email = 'owner@example.test'
const keys = Object.fromEntries(['business', 'retiring'].map(kid =>
  [kid, generateKeyPairSync('ec', { namedCurve: 'P-256' })]))
const publicKeys = Object.fromEntries(Object.entries(keys).map(([kid, { publicKey }]) =>
  [kid, publicKey.export({ format: 'jwk' })]))
const h = await harness({ bindings: {
  OWNER_EMAIL: email, MAIL_PROVIDER: 'none', RER_OWNER_CLAIM_ISSUER: issuer,
  RER_OWNER_CLAIM_INSTALLATION_ID: installationId,
  RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify(publicKeys),
} })
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')

function signed(type, overrides = {}, kid = 'business') {
  const iat = Math.floor(Date.now() / 1000)
  const payload = { v: 1, iss: issuer, aud: h.origin, installationId, email, jti: randomUUID(), iat, exp: iat + 240, ...overrides }
  const input = encode({ alg: 'ES256', typ: type, kid }) + '.' + encode(payload)
  const signature = sign('sha256', Buffer.from(input), { key: keys[kid].privateKey, dsaEncoding: 'ieee-p1363' })
  return { challenge: payload.jti, token: input + '.' + signature.toString('base64url') }
}

const statusGrant = (overrides, kid) => signed('rer-import-grant+jwt', { action: 'owner-claim-status', ...overrides }, kid)
const claim = token => h.raw('/auth/owner-claim', { body: { token, displayName: 'Morgan Reed' } })
async function status(grant, code, body = {}) {
  const response = await fetch(h.origin + '/api/rer/owner-claim-status', {
    method: 'POST', redirect: 'manual', body: JSON.stringify(body), headers: {
      'content-type': 'application/json', ...(grant ? { authorization: 'Bearer ' + grant.token } : {}),
    },
  })
  assert.equal(response.status, code, 'Signed owner status has the expected result')
  assert.equal(response.headers.get('rer-owner-claim-door'), 'seed')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.ok(!response.headers.has('set-cookie'))
  return response.json()
}

try {
  const now = Math.floor(Date.now() / 1000)
  const expired = { iat: now - 120, exp: now - 60 }
  const wrongOwner = { email: 'employee@example.test' }
  assert.deepEqual(await (await h.raw('/setup/state')).json(), { state: 'unclaimed' })
  await status(statusGrant(), 409)
  for (const overrides of [expired, wrongOwner]) {
    assert.equal((await claim(signed('rer-owner-claim+jwt', overrides).token)).status, 403)
  }
  const admission = signed('rer-owner-claim+jwt')
  const response = await claim(admission.token)
  assert.equal(response.status, 303)
  assert.equal((await claim(admission.token)).status, 409, 'A signed claim cannot be used twice')
  assert.deepEqual(await (await h.raw('/setup/state')).json(), { state: 'claimed' })
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Second Owner' } })).status, 409)
  const cookie = response.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  const session = await (await h.raw('/auth/session', { cookie })).json()
  assert.equal(session.kind, 'native')
  assert.equal(session.operator.email, email)
  const finish = await fetch(h.origin + '/setup', {
    method: 'POST', redirect: 'manual', body: new URLSearchParams({ confirm: 'yes' }),
    headers: { cookie, origin: h.origin },
  })
  assert.equal(finish.status, 303)
  assert.equal(new URL(finish.headers.get('location'), h.origin).pathname, '/app')

  const grant = statusGrant()
  const active = await status(grant, 200)
  assert.deepEqual(active.owner, { id: session.operator.id, role: 'owner', status: 'active' })
  assert.equal(active.email, email)
  assert.equal(active.installationId, installationId)
  assert.equal(active.appOrigin, h.origin)
  assert.equal(active.challenge, grant.challenge)
  assert.deepEqual(active.importDoor, { enabled: false })
  assert.deepEqual(await status(grant, 200), active, 'Repeating the read-only challenge opens no session')
  await status(undefined, 401)
  await status(statusGrant(), 400, { unexpected: true })
  for (const overrides of [expired, wrongOwner, { installationId: 'other-installation' }, { aud: 'http://other.localhost' }]) {
    await status(statusGrant(overrides), 403)
  }

  const retiring = statusGrant({}, 'retiring')
  await status(retiring, 200)
  await h.api('import.settings', cookie, { enabled: false, revokedKids: ['retiring'] })
  await status(retiring, 403)
  assert.deepEqual((await status(statusGrant(), 200)).owner, active.owner)
  console.log('Signed claim and owner status: active native owner after retirement, replay, unsigned, expired, wrong-owner, wrong-installation and revoked controls')
} finally { await h.close() }
