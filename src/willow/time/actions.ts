import type { Bindings } from '../../auth.server'
import { employerZone, type Actor } from '../actor'
import { commit, guard, insist, newId, now, one, stmt } from '../core'
import { today } from '../dates'
import type { Input } from '../input'
import {
  DIRECT_REPORT, HOURLY, SUBMISSION_MANAGER, hasSubmissionManager, mayClockIn,
  openSheet, ownSheet, revisionFence, sessionFence, shiftsOf, teamSheet, total, weekOf,
  weekHasNotEnded, type Sheet, type Shift,
} from './store'

const PUNCHES = ['clock-in', 'start-break', 'end-break', 'clock-out'] as const
type Punch = typeof PUNCHES[number]

function expectRevision(sheet: Sheet, input: Input) {
  insist(sheet.revision === input.integer('revision', { min: 1, max: Number.MAX_SAFE_INTEGER }), 'stale', 409)
}

const updatePunches = (env: Bindings, sheet: Sheet, shifts: Shift[], open: boolean) => stmt(env,
  'UPDATE wl_timesheets SET shifts = ?, clock_open = ?, revision = revision + 1 WHERE id = ?',
  JSON.stringify(shifts), Number(open), sheet.id)

function noOverlap(env: Bindings, person: string, start: number, end: number, sheet = '', shift = -1) {
  return guard(env, 'stale', `NOT EXISTS (
    SELECT 1 FROM wl_timesheets s, json_each(s.shifts) p
    WHERE s.person_id = ? AND (s.id <> ? OR p.key <> ?)
      AND json_extract(p.value, '$.clockIn') < ?
      AND COALESCE(json_extract(p.value, '$.clockOut'), ?) > ?)`,
  person, sheet, shift, end, Number.MAX_SAFE_INTEGER, start)
}

async function clockIn(env: Bindings, actor: Actor, person: string, at: number) {
  const zone = await employerZone(env)
  const date = today(zone, at)
  insist(await mayClockIn(env, person, date), 'hourly_clock_required', 403)
  insist(!await openSheet(env, person), 'shift_already_open', 409)
  const week = weekOf(zone, at)
  const sheet = await one<Sheet>(env, 'SELECT * FROM wl_timesheets WHERE person_id = ? AND week_start = ?', person, week)
  insist(!sheet || sheet.status === 'draft', 'timesheet_locked', 409)
  const id = sheet?.id ?? newId()
  const shifts = sheet ? shiftsOf(sheet) : []
  shifts.push({ clockIn: at, clockOut: null, breaks: [] })
  await commit(env, [
    sessionFence(env, actor),
    guard(env, 'stale', HOURLY, date, person),
    noOverlap(env, person, at, Number.MAX_SAFE_INTEGER),
    ...(sheet ? [
      revisionFence(env, sheet),
      updatePunches(env, sheet, shifts, true),
    ] : [
      guard(env, 'stale', 'NOT EXISTS (SELECT 1 FROM wl_timesheets WHERE person_id = ? AND week_start = ?)', person, week),
      stmt(env, 'INSERT INTO wl_timesheets (id, person_id, week_start, timezone, shifts, clock_open, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)',
        id, person, week, zone, JSON.stringify(shifts), at),
    ]),
  ], { actor: actor.id, action: 'time.clock-in', subject: id, detail: { person, shift: shifts.length - 1, at } })
  return { id }
}

export async function punch(env: Bindings, actor: Actor, input: Input) {
  input.only(['kind', 'sheet', 'revision', 'returnTo'])
  const person = actor.personId
  insist(person, 'hourly_clock_required', 403)
  const kind = input.text('kind') as Punch
  insist(PUNCHES.includes(kind), 'invalid_punch')
  const at = now()
  if (kind === 'clock-in') return clockIn(env, actor, person, at)

  const sheet = await ownSheet(env, actor, input.text('sheet'))
  insist(sheet.status === 'draft', 'timesheet_locked', 409)
  expectRevision(sheet, input)
  insist(sheet.clock_open, 'no_open_shift', 409)
  const shifts = shiftsOf(sheet)
  const shift = shifts.at(-1)!
  const last = shift.breaks.at(-1)
  insist(at >= (last?.end ?? last?.start ?? shift.clockIn), 'stale', 409)
  if (kind === 'end-break') {
    insist(last && last.end === null, 'break_not_open', 409)
    last.end = at
  } else {
    insist(last?.end !== null, 'break_already_open', 409)
    if (kind === 'start-break') shift.breaks.push({ start: at, end: null })
    else shift.clockOut = at
  }
  await commit(env, [
    sessionFence(env, actor),
    revisionFence(env, sheet),
    updatePunches(env, sheet, shifts, kind !== 'clock-out'),
  ], { actor: actor.id, action: `time.${kind}`, subject: sheet.id, detail: { person, shift: shifts.length - 1, at } })
  return { id: sheet.id }
}

export async function correctPunch(env: Bindings, actor: Actor, input: Input) {
  input.only(['sheet', 'revision', 'shift', 'punch', 'minutes', 'returnTo'])
  const sheet = await ownSheet(env, actor, input.text('sheet'))
  insist(sheet.status === 'draft', 'timesheet_locked', 409)
  expectRevision(sheet, input)
  const shifts = shiftsOf(sheet)
  const index = input.integer('shift', { max: shifts.length - 1 })!
  const shift = shifts[index]
  insist(shift.clockOut !== null, 'close_shift_first', 409)
  const kind = input.text('punch')
  const before = structuredClone(shift)
  const delta = input.integer('minutes', { min: -10_080, max: 10_080 })! * 60_000
  insist(delta !== 0, 'invalid_minutes')
  if (kind === 'clock-in') shift.clockIn += delta
  else if (kind === 'clock-out') shift.clockOut += delta
  else {
    const match = /^(break-start|break-end)-(\d+)$/.exec(kind)
    const interval = match && shift.breaks[Number(match[2])]
    insist(interval, 'invalid_punch')
    if (match[1] === 'break-start') interval.start += delta
    else interval.end = interval.end! + delta
  }

  const points = [shift.clockIn, ...shift.breaks.flatMap(interval => [interval.start, interval.end!]), shift.clockOut]
  insist(points.every((at, index) => index === 0 || at >= points[index - 1]) && shift.clockOut <= now(), 'invalid_punch_order')
  insist(weekOf(sheet.timezone, shift.clockIn) === sheet.week_start, 'punch_week_changed')
  await commit(env, [
    sessionFence(env, actor),
    revisionFence(env, sheet),
    noOverlap(env, sheet.person_id, shift.clockIn, shift.clockOut, sheet.id, index),
    updatePunches(env, sheet, shifts, !!sheet.clock_open),
  ], { actor: actor.id, action: 'time.correct', subject: sheet.id, detail: { person: sheet.person_id, shift: index, before, after: shift } })
  return { id: sheet.id }
}

export async function submitSheet(env: Bindings, actor: Actor, input: Input) {
  input.only(['sheet', 'revision', 'finalShift', 'returnTo'])
  const sheet = await ownSheet(env, actor, input.text('sheet'))
  insist(sheet.status === 'draft', 'timesheet_locked', 409)
  expectRevision(sheet, input)
  insist(!sheet.clock_open, 'close_shift_first', 409)
  const at = now()
  const date = today(await employerZone(env), at)
  insist(await hasSubmissionManager(env, date, sheet.person_id), 'timesheet_manager_required', 409)
  insist(!weekHasNotEnded(sheet, at) || input.flag('finalShift'), 'timesheet_final_shift_required', 409)
  const workedMs = total(shiftsOf(sheet))
  await commit(env, [
    sessionFence(env, actor),
    guard(env, 'timesheet_manager_required', SUBMISSION_MANAGER, date, sheet.person_id),
    revisionFence(env, sheet),
    stmt(env, "UPDATE wl_timesheets SET status = 'submitted', worked_ms = ?, submitted_at = ?, revision = revision + 1 WHERE id = ?", workedMs, at, sheet.id),
  ], { actor: actor.id, action: 'time.submit', subject: sheet.id, detail: { person: sheet.person_id, workedMs } })
  return { id: sheet.id, workedMs }
}

export async function approveSheet(env: Bindings, actor: Actor, input: Input) {
  input.only(['sheet', 'revision', 'returnTo'])
  const sheet = await teamSheet(env, actor, input.text('sheet'))
  insist(sheet, 'not_found', 404)
  insist(sheet.status === 'submitted', 'timesheet_locked', 409)
  expectRevision(sheet, input)
  const date = today(await employerZone(env))
  await commit(env, [
    sessionFence(env, actor),
    guard(env, 'stale', DIRECT_REPORT, sheet.person_id, date, actor.personId),
    revisionFence(env, sheet),
    stmt(env, "UPDATE wl_timesheets SET status = 'approved', approved_at = ?, approved_by = ?, revision = revision + 1 WHERE id = ?", now(), actor.id, sheet.id),
  ], { actor: actor.id, action: 'time.approve', subject: sheet.id, detail: { person: sheet.person_id, workedMs: sheet.worked_ms } })
  return { id: sheet.id, workedMs: sheet.worked_ms }
}
