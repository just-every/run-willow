// Initialize the certificate verifier's metadata before loading WebAuthn.
import 'reflect-metadata'
import { Buffer } from 'node:buffer'
import type { RegistrationResponseJSON, AuthenticationResponseJSON } from '@simplewebauthn/server'
import { AuthError, safeReturnTo, type Session } from '../../modules/operator-auth/index.mjs'
import { themeFrame, type FrameTheme } from '../../base/theme-frame'
import type { Bindings } from '../../auth.server'
import { commit, guard, insist, one, sha256Hex, stmt, WillowError } from '../core'
import { PASSKEY_PATH } from '../doors'
import { h, raw } from '../ui/html'
import { LIVE_SESSION, PRIVILEGED_MEMBER, passkeyAccess, proofCookie, supportsPasskeys } from './access'

const TIMEOUT = 120_000
const headers = {
  'cache-control': 'no-store',
  'referrer-policy': 'strict-origin',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex',
}
const redirect = (location: string) => new Response(null, { status: 303, headers: { ...headers, location } })
const json = (body: unknown, status = 200) => Response.json(body, { status, headers })
type Ceremony = 'register' | 'authenticate'
type Access = NonNullable<Awaited<ReturnType<typeof passkeyAccess>>>
type Credential = { credential_id: string; public_key: string; counter: number }

function destination(value: string | null) {
  const path = safeReturnTo(value)
  return /^\/(?:app|agents)(?:[/?#]|$)/.test(path) ? path : '/app'
}

export function passkeyRedirect(returnTo: string) {
  return redirect(`${PASSKEY_PATH}?${new URLSearchParams({ returnTo: destination(returnTo) })}`)
}

const credentialFor = (env: Bindings, access: Access, session: Session) =>
  one<Credential>(env, 'SELECT credential_id,public_key,counter FROM wl_passkeys WHERE member_id=? AND operator_id=?', access.member, session.operator.id)

async function page(theme: FrameTheme, method: string, enroll: boolean, returnTo: string, available: boolean) {
  const frame = await themeFrame(theme)
  const title = enroll ? 'Create a passkey' : 'Verify your passkey'
  const detail = enroll
    ? 'Your company requires a passkey for HR and payroll access. Create one using your device or a security key you can use each time you sign in.'
    : 'Use your enrolled passkey to finish signing in to Willow.'
  const html = h`<!doctype html><html lang="en"${raw(frame.htmlClass)}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>${raw(frame.head)}${available ? h`<script src="/willow-passkeys.js" defer></script>` : ''}</head><body><main>${raw(frame.brand)}<h1>${title}</h1><p>${detail}</p>
    ${available ? h`<form id="passkey" data-return-to="${returnTo}" data-endpoint="${PASSKEY_PATH}">
      <button type="submit" disabled>${title}</button>
      <p role="status"></p>
    </form><noscript><p>Enable JavaScript to use your browser’s passkey prompt.</p></noscript>`
    : h`<p>Ask your Willow owner for the installation’s HTTPS or named localhost address to complete sign-in.</p>`}
    <p><a href="/signin">Use a different account</a></p></main></body></html>`
  return new Response(method === 'HEAD' ? null : html.html, { status: available ? 200 : 409, headers: {
    ...headers, 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; ${frame.policy}`,
  } })
}

// Recheck admission in the write transaction after the browser and crypto work.
function ceremonyAuthority(access: Access, session: Session) {
  return {
    sql: `${LIVE_SESSION} AND EXISTS (SELECT 1 ${PRIVILEGED_MEMBER} AND m.id=?)
      AND EXISTS (SELECT 1 FROM wl_passkey_policy WHERE singleton=1 AND enabled=1 AND revision=?)`,
    params: [session.id, session.operator.id, Date.now(), session.operator.id, session.operator.email.toLowerCase(), session.operator.id, access.member, access.revision],
  }
}

async function options(env: Bindings, session: Session, access: Access, rpID: string) {
  const { generateRegistrationOptions, generateAuthenticationOptions } = await import('@simplewebauthn/server')
  const credential = await credentialFor(env, access, session)
  const ceremony: Ceremony = credential ? 'authenticate' : 'register'
  const publicKey = credential
    ? await generateAuthenticationOptions({ rpID, allowCredentials: [{ id: credential.credential_id }], userVerification: 'required', timeout: TIMEOUT })
    : await generateRegistrationOptions({
      rpID, rpName: 'Willow', userID: new TextEncoder().encode(access.member), userName: session.operator.email,
      attestationType: 'none', authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' }, timeout: TIMEOUT,
    })
  const authority = ceremonyAuthority(access, session)
  const saved = await stmt(env, `INSERT INTO wl_passkey_challenges (session_id,member_id,challenge,policy_revision,ceremony,expires_at)
    SELECT ?,?,?,?,?,? WHERE ${authority.sql}
    ON CONFLICT(session_id) DO UPDATE SET member_id=excluded.member_id,challenge=excluded.challenge,
    policy_revision=excluded.policy_revision,ceremony=excluded.ceremony,expires_at=excluded.expires_at`,
    session.id, access.member, publicKey.challenge, access.revision, ceremony, Date.now() + TIMEOUT, ...authority.params).run()
  insist(saved.meta.changes, 'passkey_state_changed', 409)
  return json({ ceremony, publicKey })
}

async function readCredential(request: Request) {
  insist(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json', 'unsupported_content_type', 415)
  const reader = request.body?.getReader()
  insist(reader, 'invalid_credential')
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      insist(bytes <= 32_768, 'request_too_large', 413)
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  let response: unknown
  try { response = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new WillowError('invalid_credential') }
  insist(response && typeof response === 'object' && !Array.isArray(response), 'invalid_credential')
  return response
}

async function verify(env: Bindings, request: Request, session: Session, access: Access, rpID: string) {
  const { verifyRegistrationResponse, verifyAuthenticationResponse } = await import('@simplewebauthn/server')
  const response = await readCredential(request)
  // Consume before verification so failed or concurrent submissions cannot
  // replay this ceremony. The browser can request a fresh challenge.
  const pending = await one<{ challenge: string; ceremony: Ceremony }>(env, `DELETE FROM wl_passkey_challenges
    WHERE session_id=? AND member_id=? AND policy_revision=? AND expires_at>? RETURNING challenge,ceremony`,
    session.id, access.member, access.revision, Date.now())
  insist(pending, 'passkey_challenge_expired', 409)
  const expectation = {
    expectedChallenge: pending.challenge, expectedOrigin: env.AUTH_ORIGIN, expectedRPID: rpID, requireUserVerification: true,
  }
  if (pending.ceremony === 'register') {
    const result = await verifyRegistrationResponse({ ...expectation, response: response as RegistrationResponseJSON }).catch(() => null)
    insist(result?.verified && result.registrationInfo, 'passkey_verification_failed', 403)
    const { credential } = result.registrationInfo
    const authority = ceremonyAuthority(access, session)
    await commit(env, [
      guard(env, 'passkey_state_changed', authority.sql, ...authority.params),
      guard(env, 'passkey_state_changed', 'NOT EXISTS (SELECT 1 FROM wl_passkeys WHERE member_id=? OR credential_id=?)', access.member, credential.id),
      stmt(env, 'INSERT OR IGNORE INTO wl_agent_people (operator_id,member_id) VALUES (?,?)', session.operator.id, access.member),
      stmt(env, 'INSERT INTO wl_passkeys (member_id,operator_id,credential_id,public_key,counter,created_at) VALUES (?,?,?,?,?,?)',
        access.member, session.operator.id, credential.id, Buffer.from(credential.publicKey).toString('base64url'), credential.counter, Date.now()),
    ], { actor: access.member, action: 'passkeys.enroll', subject: access.member })
    return json({ enrolled: true })
  }
  const stored = await credentialFor(env, access, session)
  insist(stored, 'passkey_state_changed', 409)
  const assertion = response as AuthenticationResponseJSON
  const userHandle = assertion.response?.userHandle
  insist(userHandle == null || userHandle === Buffer.from(access.member).toString('base64url'), 'passkey_verification_failed', 403)
  const result = await verifyAuthenticationResponse({
    ...expectation, response: assertion, credential: {
      id: stored.credential_id, publicKey: Buffer.from(stored.public_key, 'base64url'), counter: stored.counter,
    },
  }).catch(() => null)
  insist(result?.verified, 'passkey_verification_failed', 403)
  const proof = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
  const hash = await sha256Hex(proof)
  const authority = ceremonyAuthority(access, session)
  await commit(env, [
    guard(env, 'passkey_state_changed', authority.sql, ...authority.params),
    guard(env, 'passkey_state_changed', 'EXISTS (SELECT 1 FROM wl_passkeys WHERE member_id=? AND operator_id=? AND credential_id=? AND counter=?)',
      access.member, session.operator.id, stored.credential_id, stored.counter),
    stmt(env, 'UPDATE wl_passkeys SET counter=? WHERE member_id=?', result.authenticationInfo.newCounter, access.member),
    stmt(env, `INSERT INTO wl_passkey_sessions (session_id,member_id,proof_hash,expires_at) VALUES (?,?,?,?)
      ON CONFLICT(session_id) DO UPDATE SET member_id=excluded.member_id,proof_hash=excluded.proof_hash,expires_at=excluded.expires_at`,
      session.id, access.member, hash, session.expiresAt),
  ], { actor: access.member, action: 'passkeys.verify', subject: access.member })
  return Response.json({ verified: true }, { headers: { ...headers, 'set-cookie': proofCookie(env, proof, session.expiresAt) } })
}

export async function passkeyResponse(env: Bindings, request: Request, sessionFor: () => Promise<Session | null>, theme: FrameTheme) {
  const url = new URL(request.url)
  const screen = url.pathname === PASSKEY_PATH
  const returnTo = destination(url.searchParams.get('returnTo'))
  try {
    if (screen) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method_not_allowed' }, 405)
    } else {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
      insist(request.headers.get('origin') === env.AUTH_ORIGIN && request.headers.get('sec-fetch-site') !== 'cross-site', 'invalid_origin', 403)
    }
    insist(!request.headers.has('authorization'), 'person_session_required', 403)
    const session = await sessionFor()
    if (!session) return screen ? redirect(`/signin?${new URLSearchParams({ returnTo })}`) : json({ error: 'authentication_required' }, 401)
    const access = await passkeyAccess(env, request, session)
    if (!access || access.verified) return screen ? redirect(returnTo) : json({ error: 'passkey_not_required' }, 409)
    const available = supportsPasskeys(env.AUTH_ORIGIN)
    if (screen) return await page(theme, request.method, !await credentialFor(env, access, session), returnTo, available)
    insist(available, 'passkey_origin_required', 409)
    const rpID = new URL(env.AUTH_ORIGIN).hostname
    return url.pathname.endsWith('/options') ? await options(env, session, access, rpID) : await verify(env, request, session, access, rpID)
  } catch (error) {
    if (error instanceof WillowError || error instanceof AuthError) return json({ error: error.code }, error.status)
    return json({ error: 'passkey_unavailable' }, 503)
  }
}
