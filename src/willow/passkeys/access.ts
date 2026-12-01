import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import type { Actor } from '../actor'
import type { Input } from '../input'
import { commit, guard, insist, one, sha256Hex, stmt } from '../core'

// Resolve through the same durable operator binding as currentActor, including
// installations whose first sign-in has not created that binding yet.
export const ACTIVE_MEMBER = `FROM wl_members m LEFT JOIN wl_agent_people b ON b.member_id=m.id
  WHERE m.status='active' AND (b.operator_id=? OR (b.operator_id IS NULL AND m.email=?
    AND NOT EXISTS (SELECT 1 FROM wl_agent_people bound WHERE bound.operator_id=?)))`

export const LIVE_SESSION = `EXISTS (SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
  WHERE s.id=? AND o.id=? AND o.status='active' AND s.operator_version=o.version AND s.revoked_at IS NULL AND s.expires_at>?)`

export async function passkeyPolicy(env: Bindings) {
  return !!(await one<{enabled: number}>(env, 'SELECT enabled FROM wl_passkey_policy WHERE singleton=1'))?.enabled
}

export function supportsPasskeys(origin: string) {
  const { hostname, protocol } = new URL(origin)
  const ipAddress = hostname.includes(':') || /^(?:\d+\.){3}\d+$/.test(hostname)
  return !ipAddress && (protocol === 'https:' || protocol === 'http:' && /(?:^|\.)localhost$/.test(hostname))
}

export async function configurePasskeys(env: Bindings, actor: Actor, input: Input) {
  insist(actor.owner, 'owner_required', 403)
  const setting = input.text('required')
  insist(setting === 'yes' || setting === 'no', 'invalid_input')
  const enabled = setting === 'yes'
  insist(!enabled || supportsPasskeys(env.AUTH_ORIGIN), 'passkey_origin_required', 409)
  await commit(env, [
    guard(env, 'access_changed', `EXISTS (SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
      WHERE s.id=? AND o.role='owner' AND o.status='active' AND s.operator_version=o.version
      AND s.revoked_at IS NULL AND s.expires_at>?)`, actor.sessionId, Date.now()),
    stmt(env, 'UPDATE wl_passkey_policy SET enabled=?, revision=revision+1 WHERE singleton=1 AND enabled<>?', Number(enabled), Number(enabled)),
  ], { actor: actor.id, action: 'passkeys.configure', subject: 'sign-in', detail: { required: enabled } })
  return { required: enabled }
}

function cookieName(env: Bindings) {
  const origin = new URL(env.AUTH_ORIGIN)
  return env.AUTH_LOCAL === 'true' ? `willow_passkey_${origin.port || (origin.protocol === 'https:' ? '443' : '80')}` : '__Host-willow_passkey'
}

export function proofCookie(env: Bindings, value: string, expiresAt: number) {
  const seconds = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))
  const secure = new URL(env.AUTH_ORIGIN).protocol === 'https:' ? '; Secure' : ''
  return `${cookieName(env)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure}`
}

export async function passkeyAccess(env: Bindings, request: Request, session: Session) {
  if (session.operator.role === 'owner') return null
  // Include equivalent direct and custom/scoped HR and payroll grants. The
  // assigned level can require a factor even on a day its scope reaches no one.
  const member = await one<{ id: string; revision: number }>(env, `SELECT m.id, (SELECT revision FROM wl_passkey_policy WHERE singleton=1) AS revision ${ACTIVE_MEMBER}
    AND (SELECT enabled FROM wl_passkey_policy WHERE singleton=1)=1
    AND (EXISTS (SELECT 1 FROM wl_effective_permissions p WHERE p.member_id=m.id
      AND p.permission IN ('people.manage','pay.read','payroll.handoff'))
    OR EXISTS (SELECT 1 FROM wl_member_levels a JOIN wl_levels l ON l.id=a.level_id
      JOIN wl_level_permissions p ON p.level_id=l.id WHERE a.member_id=m.id AND l.scope_kind<>'everyone'
      AND p.permission IN ('people.manage','pay.read','payroll.handoff')))`, session.operator.id, session.operator.email.toLowerCase(), session.operator.id)
  if (!member) return null
  // A copied first-factor cookie remains insufficient after the real browser
  // completes verification. Only that browser receives the second cookie.
  const prefix = cookieName(env) + '='
  const values = (request.headers.get('cookie') ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(prefix))
  const proof = values.length === 1 ? values[0].slice(prefix.length) : ''
  const verified = /^[A-Za-z0-9_-]{43}$/.test(proof) && !!await one(env,
    'SELECT 1 FROM wl_passkey_sessions WHERE session_id=? AND member_id=? AND proof_hash=? AND expires_at>?',
    session.id, member.id, await sha256Hex(proof), Date.now())
  return { member: member.id, revision: member.revision, verified }
}

export async function expirePasskeySessions(env: Bindings, at: number) {
  await env.DB.batch([
    stmt(env, 'DELETE FROM wl_passkey_challenges WHERE expires_at<=?', at),
    stmt(env, 'DELETE FROM wl_passkey_sessions WHERE expires_at<=?', at),
  ])
}
