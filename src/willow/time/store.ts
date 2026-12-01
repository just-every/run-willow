import type { Bindings } from '../../auth.server'
import { employerZone, type Actor } from '../actor'
import { all, guard, insist, now, one } from '../core'
import { addDays, today, weekday } from '../dates'
import { CURRENT_TERMS } from '../employment'

export interface Break { start: number; end: number | null }
export interface Shift { clockIn: number; clockOut: number | null; breaks: Break[] }

export interface Sheet {
  id: string
  person_id: string
  week_start: string
  timezone: string
  shifts: string
  clock_open: 0 | 1
  revision: number
  status: 'draft' | 'submitted' | 'approved'
  worked_ms: number | null
  submitted_at: number | null
  approved_at: number | null
}

export const weekOf = (zone: string, at: number) => {
  const date = today(zone, at)
  return addDays(date, -weekday(date))
}

export const shiftsOf = (sheet: Sheet): Shift[] => JSON.parse(sheet.shifts)

export const worked = (shift: Shift): number | null => shift.clockOut === null ? null :
  shift.clockOut - shift.clockIn - shift.breaks.reduce((sum, interval) => sum + interval.end! - interval.start, 0)

export const total = (shifts: Shift[]) => shifts.reduce((sum, shift) => sum + (worked(shift) ?? 0), 0)

const TIME_DAY = 'WITH time_day(day) AS (VALUES (?))'
const DAY = '(SELECT day FROM time_day)'
const ACTIVE_TERMS = `(${CURRENT_TERMS.replaceAll('?1', DAY)}) current JOIN wl_periods p ON p.id = current.period_id`

// The pay table supplies an eligibility predicate. No pay fields enter the projection.
export const HOURLY = `EXISTS (${TIME_DAY} SELECT 1 FROM ${ACTIVE_TERMS}
  JOIN wl_term_pay pay ON pay.term_id = current.id
  WHERE current.person_id = ? AND p.start_date <= ${DAY} AND pay.pay_basis = 'hourly')`

const CURRENT_MANAGERS = `SELECT current.person_id, current.manager_person_id FROM ${ACTIVE_TERMS}
  WHERE p.start_date <= ${DAY} AND EXISTS (
    SELECT 1 FROM wl_periods manager
    WHERE manager.person_id = current.manager_person_id
      AND manager.start_date <= ${DAY} AND (manager.end_date IS NULL OR manager.end_date >= ${DAY})
  )`

const DIRECT_REPORTS = `${TIME_DAY} SELECT person_id FROM (${CURRENT_MANAGERS}) WHERE manager_person_id = ?`

export const DIRECT_REPORT = `? IN (${DIRECT_REPORTS})`

export const SUBMISSION_MANAGER = `EXISTS (${TIME_DAY} SELECT 1 FROM (${CURRENT_MANAGERS}) reports
  JOIN wl_members m ON m.person_id = reports.manager_person_id AND m.status = 'active'
  LEFT JOIN wl_agent_people b ON b.member_id = m.id
  JOIN oa_operators o ON o.id = b.operator_id OR (b.operator_id IS NULL AND lower(o.email) = m.email)
  WHERE reports.person_id = ? AND o.status IN ('active', 'invited'))`

export async function hasSubmissionManager(env: Bindings, date: string, person: string) {
  return (await one<{ allowed: number }>(env, `SELECT ${SUBMISSION_MANAGER} AS allowed`, date, person))?.allowed === 1
}

export async function mayClockIn(env: Bindings, person: string, date: string) {
  return (await one<{ allowed: number }>(env, `SELECT ${HOURLY} AS allowed`, date, person))?.allowed === 1
}

export function sessionFence(env: Bindings, actor: Actor) {
  return guard(env, 'stale', `EXISTS (
    SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id = s.operator_id
    JOIN wl_agent_people b ON b.operator_id = o.id JOIN wl_members m ON m.id = b.member_id
    WHERE s.id = ? AND m.id = ? AND m.person_id = ? AND m.status = 'active'
      AND o.status = 'active' AND o.version = s.operator_version
      AND s.revoked_at IS NULL AND s.expires_at > ?)`, actor.sessionId, actor.id, actor.personId, now())
}

export const revisionFence = (env: Bindings, sheet: Sheet) => guard(env, 'stale',
  'EXISTS (SELECT 1 FROM wl_timesheets WHERE id = ? AND revision = ? AND status = ?)',
  sheet.id, sheet.revision, sheet.status)

export const openSheet = (env: Bindings, person: string) =>
  one<Sheet>(env, 'SELECT * FROM wl_timesheets WHERE person_id = ? AND clock_open = 1', person)

export async function ownSheet(env: Bindings, actor: Actor, id: string) {
  const sheet = await one<Sheet>(env, 'SELECT * FROM wl_timesheets WHERE id = ? AND person_id = ?', id, actor.personId)
  insist(sheet, 'not_found', 404)
  return sheet
}

export async function teamSheet(env: Bindings, actor: Actor, id: string) {
  return await one<Sheet & { name: string }>(env, `SELECT s.*, COALESCE(p.preferred_name, p.legal_name) AS name
    FROM wl_timesheets s JOIN wl_people p ON p.id = s.person_id
    WHERE s.person_id IN (${DIRECT_REPORTS}) AND s.person_id <> ? AND s.status <> 'draft' AND s.id = ?`,
  actor.today, actor.personId, actor.personId, id)
}

type Summary = Pick<Sheet, 'id' | 'week_start' | 'status' | 'worked_ms'>
const SUMMARY = 's.id, s.week_start, s.status, s.worked_ms'

function project(sheet: Summary) {
  return { id: sheet.id, weekStart: sheet.week_start, weekEnd: addDays(sheet.week_start, 6), status: sheet.status, workedMs: sheet.worked_ms }
}

export async function timeHome(env: Bindings, actor: Actor) {
  const [open, own, team, hourly, zone] = await Promise.all([
    actor.personId ? openSheet(env, actor.personId) : null,
    all<Summary>(env, `SELECT ${SUMMARY} FROM wl_timesheets s WHERE s.person_id = ? ORDER BY s.week_start DESC`, actor.personId),
    all<Summary & { name: string }>(env, `SELECT ${SUMMARY}, COALESCE(p.preferred_name, p.legal_name) AS name
      FROM wl_timesheets s JOIN wl_people p ON p.id = s.person_id
      WHERE s.person_id IN (${DIRECT_REPORTS}) AND s.person_id <> ? AND s.status <> 'draft'
      ORDER BY s.status DESC, s.week_start DESC, name`, actor.today, actor.personId, actor.personId),
    actor.personId ? mayClockIn(env, actor.personId, actor.today) : false,
    employerZone(env),
  ])
  const shift = open ? shiftsOf(open).at(-1)! : null
  const currentWeek = weekOf(zone, now())
  const lockedWeek = own.find(sheet => sheet.week_start === currentWeek && sheet.status !== 'draft')
  return {
    clock: open && shift
      ? { sheet: open.id, revision: open.revision, timezone: open.timezone, shift }
      : null,
    mayStart: hourly && !lockedWeek,
    lockedWeek: lockedWeek?.id ?? null,
    own: own.map(project),
    team: team.map(sheet => ({ ...project(sheet), name: sheet.name })),
  }
}

export async function timesheet(env: Bindings, actor: Actor, id: string) {
  const own = await one<Sheet>(env, 'SELECT * FROM wl_timesheets WHERE id = ? AND person_id = ?', id, actor.personId)
  const team = own ? null : await teamSheet(env, actor, id)
  const sheet = own ?? team
  insist(sheet, 'not_found', 404)
  const shifts = shiftsOf(sheet)
  const readyToSubmit = !!own && sheet.status === 'draft' && !sheet.clock_open
  const managerAvailable = readyToSubmit && await hasSubmissionManager(env, actor.today, sheet.person_id)
  return {
    ...project(sheet),
    name: team?.name,
    timezone: sheet.timezone,
    revision: sheet.revision,
    shifts: shifts.map(shift => ({ ...shift, workedMs: worked(shift) })),
    workedMs: sheet.worked_ms ?? total(shifts),
    submittedAt: sheet.submitted_at,
    approvedAt: sheet.approved_at,
    maySubmit: managerAvailable,
    needsManager: readyToSubmit && !managerAvailable,
    needsFinalShiftConfirmation: managerAvailable && weekHasNotEnded(sheet, now()),
    mayCorrect: !!own && sheet.status === 'draft',
    mayApprove: !!team && sheet.status === 'submitted',
  }
}

export const weekHasNotEnded = (sheet: Sheet, at: number) => today(sheet.timezone, at) <= addDays(sheet.week_start, 6)
