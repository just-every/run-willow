import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { isCredentialActor } from '../api-credentials/principal'
import { commit, guard, insist, newId, now, one, stmt } from '../core'
import { isDate, parseHours } from '../dates'
import type { Input } from '../input'

export const ACA_HOURS_ACTION = 'aca.hours'
export const canMeasureAca = (actor: Actor) => !isCredentialActor(actor) && can(actor, 'people.manage') && can(actor, 'reports.read')

export function acaMonth(value: string) {
  insist(isDate(value + '-01'), 'invalid_aca_month')
  return value
}

export async function recordAcaHours(env: Bindings, actor: Actor, input: Input) {
  insist(canMeasureAca(actor), 'forbidden', 403)
  input.only(['returnTo', 'person', 'month', 'hours', 'sourceReference', 'revision'])
  const person = input.text('person'), month = acaMonth(input.text('month'))
  insist(month < actor.today.slice(0, 7), 'aca_month_open')
  const entered = input.text('hours')
  const minutes = parseHours(entered, 'invalid_aca_hours')
  insist(!entered.startsWith('-'), 'invalid_aca_hours')
  const sourceReference = input.text('sourceReference', { max: 160 })
  const revision = input.text('revision', { optional: true })
  const next = newId(), at = now()
  const eligible = `EXISTS (SELECT 1 FROM (SELECT ? AS person_id, ? || '-01' AS start_date) target
    JOIN wl_periods p ON p.person_id = target.person_id
    AND p.start_date < date(target.start_date, '+1 month') AND (p.end_date IS NULL OR p.end_date >= target.start_date)
    WHERE NOT EXISTS (SELECT 1 FROM wl_erasure_requests r WHERE r.person_id = target.person_id AND r.receipt_id IS NOT NULL))`
  insist(await one(env, `SELECT 1 WHERE ${eligible}`, person, month), 'aca_person_not_employed', 404)

  await commit(env, [
    guard(env, 'access_changed', `EXISTS (
      SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id = s.operator_id
      JOIN wl_members m ON m.id = ?
      LEFT JOIN wl_agent_people a ON a.member_id = m.id
      WHERE s.id = ? AND s.operator_version = o.version AND s.revoked_at IS NULL AND s.expires_at > ?
        AND (a.operator_id = o.id OR (a.operator_id IS NULL AND m.email = lower(o.email)))
        AND o.status = 'active' AND m.status = 'active'
        AND (o.role = 'owner' OR (SELECT COUNT(DISTINCT permission) FROM wl_effective_permissions
          WHERE member_id = m.id AND permission IN ('people.manage', 'reports.read')) = 2))`, actor.id, actor.sessionId, at),
    guard(env, 'stale', eligible, person, month),
    guard(env, 'stale', "COALESCE((SELECT revision FROM wl_aca_hours WHERE month = ? AND person_id = ?), '') = ?", month, person, revision),
    stmt(env, `INSERT INTO wl_aca_hours (person_id, month, minutes, source_reference, revision, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (month, person_id) DO UPDATE SET
      minutes = excluded.minutes, source_reference = excluded.source_reference, revision = excluded.revision, recorded_at = excluded.recorded_at`,
    person, month, minutes, sourceReference, next, at),
  ], { actor: actor.id, action: ACA_HOURS_ACTION, subject: person, detail: { month, revision: next } })
  return { person, month, minutes, sourceReference, revision: next, recordedAt: at }
}
