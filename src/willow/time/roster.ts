import type { Bindings } from '../../auth.server'
import { employerZone, type Actor } from '../actor'
import { all, commit, guard, insist, newId, now, sha256Hex, stmt } from '../core'
import { addDays, requireDate, weekday } from '../dates'
import { CURRENT_TERMS } from '../employment'
import type { Input } from '../input'

interface Shift {
  id: string
  person: string
  start: string
  end: string
  revision: number
  publishedAt: number | null
}

const SHIFT_COLUMNS = 'id, person_id AS person, start_at AS start, end_at AS end, revision, published_at AS publishedAt'

function weekRange(date: string) {
  const week = requireDate(addDays(requireDate(date, 'invalid_roster_week'), -weekday(date)), 'invalid_roster_week')
  const next = requireDate(addDays(week, 7), 'invalid_roster_week')
  return { week, next }
}

// Use the same effective-dated direct team as actorFor, including a person's first upcoming terms.
const team = (date: string, manager: string) => `SELECT person_id FROM (${CURRENT_TERMS.replaceAll('?1', date)}) WHERE manager_person_id = ${manager}`
const drafts = (date: string, manager: string, week: string, next: string) =>
  `published_at IS NULL AND start_at >= ${week} AND start_at < ${next} AND person_id IN (${team(date, manager)})`

// Sort draft IDs so this matches the revision list checked inside the publish transaction.
const snapshot = (shifts: Shift[]) => JSON.stringify(shifts.map(shift => [shift.id, shift.revision]).sort())

export async function roster(env: Bindings, actor: Actor, date = actor.today) {
  const { week, next } = weekRange(date)
  const [timezone, mine] = await Promise.all([
    employerZone(env),
    actor.personId ? all<Omit<Shift, 'person' | 'revision'>>(env, `
      SELECT id, start_at AS start, end_at AS end, published_at AS publishedAt FROM wl_shifts
      WHERE person_id=? AND published_at IS NOT NULL AND start_at<? AND end_at>?
      ORDER BY start_at, id`, actor.personId, next, `${week}T00:00`) : [],
  ])
  const manager = actor.personId
  if (!manager || !actor.reports.size) return { week, next, timezone, mine, team: null }

  const [people, shifts] = await Promise.all([
    all<{ id: string; name: string }>(env, `
      SELECT id, COALESCE(NULLIF(preferred_name,''), legal_name) AS name FROM wl_people
      WHERE id IN (${team('?1', '?2')}) ORDER BY name, id`, actor.today, manager),
    all<Shift>(env, `SELECT ${SHIFT_COLUMNS} FROM wl_shifts
      WHERE person_id IN (${team('?1', '?2')}) AND start_at<?4
      AND (start_at>=?3 OR (published_at IS NOT NULL AND end_at>?5))
      ORDER BY start_at, id`, actor.today, manager, week, next, `${week}T00:00`),
  ])
  const pending = shifts.filter(shift => shift.publishedAt === null)
  const publication = pending.length ? await sha256Hex(snapshot(pending)) : null
  return { week, next, timezone, mine, team: { people, shifts, publication } }
}

function teamSession(env: Bindings, actor: Actor) {
  return guard(env, 'stale', `EXISTS(
    SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
    JOIN wl_agent_people b ON b.operator_id=o.id
    JOIN wl_members m ON m.id=b.member_id
    WHERE s.id=? AND m.id=? AND m.person_id=? AND m.status='active' AND o.status='active'
    AND s.revoked_at IS NULL AND s.operator_version=o.version AND s.expires_at>?
  )`, actor.sessionId, actor.id, actor.personId, now())
}

function teamPerson(env: Bindings, actor: Actor, input: Input) {
  const person = input.text('person')
  insist(actor.personId && actor.reports.has(person), 'shift_outside_team', 403)
  const authority = guard(env, 'stale', `?4 IN (${team('?2', '?3')})`, actor.today, actor.personId, person)
  return { person, authority }
}

function shiftTime(input: Input, field: 'start' | 'end') {
  const time = input.text(field)
  insist(/^([01]\d|2[0-3]):[0-5]\d$/.test(time), 'invalid_shift_time')
  return time
}

// An end at midnight does not require employment on the following day.
const employed = (person: string, start: string, end: string) => `EXISTS(
  SELECT 1 FROM wl_periods p WHERE p.person_id=${person} AND p.start_date<=date(${start})
  AND (p.end_date IS NULL OR p.end_date>=date(${end}, '-1 minute'))
)`

export async function saveShift(env: Bindings, actor: Actor, input: Input) {
  const { person, authority } = teamPerson(env, actor, input)
  const existing = input.text('shift', { optional: true })
  const id = existing || newId()
  const revision = existing ? input.integer('revision', { min: 1, max: Number.MAX_SAFE_INTEGER })! : 0
  const date = requireDate(input.text('date'), 'invalid_shift_date')
  const startTime = shiftTime(input, 'start')
  const endTime = shiftTime(input, 'end')
  insist(startTime !== endTime, 'invalid_shift_time')
  const endDate = endTime < startTime ? requireDate(addDays(date, 1), 'invalid_shift_date') : date
  const start = `${date}T${startTime}`, end = `${endDate}T${endTime}`
  const changedAt = now()
  await commit(env, [
    teamSession(env, actor),
    authority,
    ...(existing ? [draftRevision(env, id, person, revision), draftNotHeld(env, person)] : []),
    guard(env, 'shift_outside_employment', employed('?2', '?3', '?4'), person, start, end),
    guard(env, 'shift_overlap', `NOT EXISTS(SELECT 1 FROM wl_shifts
      WHERE person_id=? AND id<>? AND start_at<? AND end_at>?)`, person, id, end, start),
    existing
      ? stmt(env, 'UPDATE wl_shifts SET start_at=?, end_at=?, revision=revision+1, updated_at=? WHERE id=?', start, end, changedAt, id)
      : stmt(env, 'INSERT INTO wl_shifts (id, person_id, start_at, end_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, person, start, end, changedAt),
  ], { actor: actor.id, action: existing ? 'shift.edit' : 'shift.add', subject: person, detail: { shift: id } })
  return { id, revision: revision + 1, notice: 'Draft shift saved.' }
}

const draftRevision = (env: Bindings, id: string, person: string, revision: number) =>
  guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_shifts WHERE id=? AND person_id=? AND revision=? AND published_at IS NULL)', id, person, revision)

// Date-range holds cover the person's overlapping employment, as in retention previews.
const draftNotHeld = (env: Bindings, person: string) =>
  guard(env, 'shift_held', `NOT EXISTS (
    SELECT 1 FROM wl_holds h WHERE h.released_at IS NULL AND (
      h.scope_kind = 'employer'
      OR (h.scope_kind = 'person' AND h.scope_ref = ?2)
      OR (h.scope_kind = 'record_class' AND h.scope_ref = 'personnel')
      OR (h.scope_kind = 'date_range' AND EXISTS (
        SELECT 1 FROM wl_periods p WHERE p.person_id = ?2
          AND p.start_date <= h.to_date AND (p.end_date IS NULL OR p.end_date >= h.from_date)
      ))
    )
  )`, person)

export async function removeShift(env: Bindings, actor: Actor, input: Input) {
  const { person, authority } = teamPerson(env, actor, input)
  const id = input.text('shift')
  const revision = input.integer('revision', { min: 1, max: Number.MAX_SAFE_INTEGER })!
  await commit(env, [
    teamSession(env, actor),
    authority,
    draftRevision(env, id, person, revision),
    draftNotHeld(env, person),
    stmt(env, 'DELETE FROM wl_shifts WHERE id=?', id),
  ], { actor: actor.id, action: 'shift.remove', subject: person, detail: { shift: id } })
  return { notice: 'Draft shift removed.' }
}

export async function publishWeek(env: Bindings, actor: Actor, input: Input) {
  const manager = actor.personId
  insist(manager && actor.reports.size, 'shift_outside_team', 403)
  const { week, next } = weekRange(input.text('week'))
  const reviewed = input.text('publication', { max: 64 })
  const pending = await all<Shift>(env, `SELECT ${SHIFT_COLUMNS} FROM wl_shifts
    WHERE ${drafts('?1', '?2', '?3', '?4')}`, actor.today, manager, week, next)
  const expected = snapshot(pending)
  insist(pending.length && await sha256Hex(expected) === reviewed, 'roster_changed', 409)
  const ids = JSON.stringify(pending.map(shift => shift.id))
  const at = now()
  await commit(env, [
    teamSession(env, actor),
    // A concurrent draft or team change must not publish a different set of shifts.
    guard(env, 'roster_changed', `(SELECT json_group_array(json_array(id, revision)) FROM (
      SELECT id, revision FROM wl_shifts WHERE ${drafts('?2', '?3', '?4', '?5')} ORDER BY id
    ))=?6`, actor.today, manager, week, next, expected),
    guard(env, 'shift_outside_employment', `NOT EXISTS(SELECT 1 FROM wl_shifts s
      WHERE s.id IN (SELECT value FROM json_each(?)) AND NOT ${employed('s.person_id', 's.start_at', 's.end_at')})`, ids),
    stmt(env, 'UPDATE wl_shifts SET published_at=?, updated_at=? WHERE id IN (SELECT value FROM json_each(?))', at, at, ids),
  ], { actor: actor.id, action: 'shift.publish', subject: manager, detail: { week, count: pending.length } })
  return { week, count: pending.length, notice: 'Week published.' }
}
