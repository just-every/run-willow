import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import type { Actor } from '../actor'
import type { Input } from '../input'
import { all, commit, guard, insist, one, sha256Hex, stmt } from '../core'

// Resolve through the same durable operator binding as currentActor, including
// installations whose first sign-in has not created that binding yet.
const ACTIVE_MEMBER = `FROM wl_members m LEFT JOIN wl_agent_people b ON b.member_id=m.id
  WHERE m.status='active' AND (b.operator_id=? OR (b.operator_id IS NULL AND m.email=?
    AND NOT EXISTS (SELECT 1 FROM wl_agent_people bound WHERE bound.operator_id=?)))`

export const LIVE_SESSION = `EXISTS (SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
  WHERE s.id=? AND o.id=? AND o.status='active' AND s.operator_version=o.version AND s.revoked_at IS NULL AND s.expires_at>?)`

const PRIVILEGED = `(EXISTS (SELECT 1 FROM wl_effective_permissions p WHERE p.member_id=m.id
    AND p.permission IN ('people.manage','pay.read','payroll.handoff'))
  OR EXISTS (SELECT 1 FROM wl_member_levels a JOIN wl_levels l ON l.id=a.level_id
    JOIN wl_level_permissions p ON p.level_id=l.id WHERE a.member_id=m.id AND l.scope_kind<>'everyone'
    AND p.permission IN ('people.manage','pay.read','payroll.handoff')))`
export const PRIVILEGED_MEMBER = `${ACTIVE_MEMBER} AND ${PRIVILEGED}`

function ownerSession(env: Bindings, actor: Actor, at: number) {
  return guard(env, 'access_changed', `EXISTS (SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
    WHERE s.id=? AND o.role='owner' AND o.status='active' AND s.operator_version=o.version
    AND s.revoked_at IS NULL AND s.expires_at>?)`, actor.sessionId, at)
}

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
    ownerSession(env, actor, Date.now()),
    stmt(env, 'UPDATE wl_passkey_policy SET enabled=?, revision=revision+1 WHERE singleton=1 AND enabled<>?', Number(enabled), Number(enabled)),
  ], { actor: actor.id, action: 'passkeys.configure', subject: 'sign-in', detail: { required: enabled } })
  return { required: enabled }
}

const ENROLLMENTS = `FROM wl_passkeys p JOIN wl_members m ON m.id=p.member_id
  JOIN oa_operators o ON o.id=p.operator_id WHERE m.status='active' AND o.role<>'owner'`

export const PASSKEY_RESET_REASONS = [
  { value: 'lost', label: 'Passkey lost' },
  { value: 'device_replaced', label: 'Device replaced' },
  { value: 'suspected_compromise', label: 'Suspected compromise' },
]

export function passkeyEnrollments(env: Bindings, actor: Actor) {
  insist(actor.owner, 'owner_required', 403)
  return all<{member: string; name: string; email: string; enrolledAt: number}>(env,
    `SELECT m.id AS member,m.name,o.email,p.created_at AS enrolledAt ${ENROLLMENTS} ORDER BY m.name,m.id`)
}

export async function resetPasskey(env: Bindings, actor: Actor, input: Input) {
  insist(actor.owner, 'owner_required', 403)
  const member = input.text('member')
  insist(member !== actor.id, 'owner_passkey_reset', 403)
  const enrolledAt = input.integer('enrolledAt', { min: 1, max: Number.MAX_SAFE_INTEGER })
  const reason = input.text('reason')
  insist(PASSKEY_RESET_REASONS.some(option => option.value === reason), 'invalid_reason')
  const enrollment = await one<{ operator_id: string }>(env,
    `SELECT p.operator_id ${ENROLLMENTS} AND m.id=? AND p.created_at=?`, member, enrolledAt)
  insist(enrollment, 'passkey_enrollment_changed', 409)
  const operator = enrollment.operator_id
  const at = Date.now()
  await commit(env, [
    ownerSession(env, actor, at),
    guard(env, 'passkey_enrollment_changed', `EXISTS (SELECT 1 ${ENROLLMENTS} AND m.id=? AND p.created_at=? AND p.operator_id=?)`, member, enrolledAt, operator),
    stmt(env, 'UPDATE oa_sessions SET revoked_at=? WHERE operator_id=? AND revoked_at IS NULL AND expires_at>?', at, operator, at),
    stmt(env, 'UPDATE oa_tokens SET revoked_at=? WHERE operator_id=? AND revoked_at IS NULL AND consumed_at IS NULL', at, operator),
    stmt(env, 'DELETE FROM wl_passkey_challenges WHERE member_id=?', member),
    stmt(env, 'DELETE FROM wl_passkeys WHERE member_id=?', member),
  ], { actor: actor.id, action: 'passkeys.reset', subject: member, detail: { reason } })
  return { reset: true }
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
  const member = await one<{ id: string; revision: number }>(env, `SELECT m.id, (SELECT revision FROM wl_passkey_policy WHERE singleton=1) AS revision ${PRIVILEGED_MEMBER}
    AND (SELECT enabled FROM wl_passkey_policy WHERE singleton=1)=1`, session.operator.id, session.operator.email.toLowerCase(), session.operator.id)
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
