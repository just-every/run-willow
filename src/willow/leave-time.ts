import type { Bindings } from '../auth.server'
import { all, guard, insist, json, WillowError, type Row } from './core'
import type { Input } from './input'

export type LeaveTime = { startTime: string; endTime: string }
export type WorkdayTime = LeaveTime & { workdayStart: string; workdayEnd: string }
export type LeaveDay = { date: string; minutes: number; schedule: string | null; holiday?: string; time?: WorkdayTime }

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
const hhmm = (minute: number) => [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':')

/** Schedules supply a duration, not a start time. Keep the local start with this calculation. */
export function requestedTime(input: Input | undefined, start: string, end: string) {
  if (!input || !['workdayStart', 'startTime', 'endTime'].some(name => input.has(name))) return
  insist(start === end, 'leave_time_one_day')
  const read = (name: string) => {
    const value = input.text(name, { optional: true })
    insist(clock.test(value), 'invalid_leave_time')
    return value
  }
  const workdayStart = read('workdayStart'), startTime = read('startTime'), endTime = read('endTime')
  insist(startTime < endTime, 'leave_time_order')
  return { workdayStart, startTime, endTime }
}

export function scheduledLeave(scheduled: number, time: ReturnType<typeof requestedTime>) {
  if (!time || scheduled === 0) return { minutes: scheduled }
  const end = minutes(time.workdayStart) + scheduled
  insist(end <= 1440 && time.startTime >= time.workdayStart && minutes(time.endTime) <= end, 'leave_outside_workday')
  return { minutes: minutes(time.endTime) - minutes(time.startTime), time: { ...time, workdayEnd: hhmm(end) } }
}

function recordedDays(calculation: string): LeaveDay[] {
  const days = json<{ days?: LeaveDay[] }>(calculation, {})?.days
  return Array.isArray(days) ? days : []
}

/** The shared calendar shows the absence interval only, never the work schedule. */
export function absenceTime(calculation: string): Partial<LeaveTime> {
  const time = recordedDays(calculation)[0]?.time
  return time ? { startTime: time.startTime, endTime: time.endTime } : {}
}

type Dated = { startDate: string; startTime?: string }
export const byLeaveStart = (a: Dated, b: Dated) =>
  a.startDate.localeCompare(b.startDate) || (a.startTime ?? '').localeCompare(b.startTime ?? '')

export function intersection(a: LeaveTime, b: LeaveTime) {
  const startTime = a.startTime > b.startTime ? a.startTime : b.startTime
  const endTime = a.endTime < b.endTime ? a.endTime : b.endTime
  return startTime < endTime ? { startTime, endTime } : null
}

/** Dates without times reserve the scheduled day. A recorded zero never needs cover. */
export function overlaps(days: LeaveDay[], row: Row, recorded = recordedDays(row.calculation)) {
  const booked = new Map(recorded.map(day => [day.date, day]))
  return days.some(day => {
    if (!day.minutes || day.date < row.start_date || day.date > row.end_date) return false
    const other = booked.get(day.date)
    return other?.minutes !== 0 && (!day.time || !other?.time || !!intersection(day.time, other.time))
  })
}

/** Corrections create a new ID. Recheck for new active IDs in the same batch as the ledger write. */
export async function checkBookings(env: Bindings, person: string, days: LeaveDay[], except = '') {
  const active = "person_id = ? AND status IN ('pending', 'approved') AND start_date <= ? AND end_date >= ? AND id <> ?"
  const args = [person, days.at(-1)!.date, days[0].date, except]
  const rows = await all(env, `SELECT id, start_date, end_date, calculation FROM wl_leave_requests WHERE ${active}`, ...args)
  const time = days[0].time
  let conflict: 'overlaps_existing_leave' | 'leave_workday_mismatch' | undefined
  for (const row of rows) {
    const recorded = recordedDays(row.calculation)
    if (overlaps(days, row, recorded)) {
      conflict = 'overlaps_existing_leave'
      break
    }
    const existing = recorded[0]?.time
    if (time && existing && (existing.workdayStart !== time.workdayStart || existing.workdayEnd !== time.workdayEnd)) {
      conflict = 'leave_workday_mismatch'
    }
  }
  return {
    conflict,
    guard() {
      if (conflict) throw new WillowError(conflict, 409)
      return guard(env, 'stale', `NOT EXISTS (SELECT 1 FROM wl_leave_requests WHERE ${active}
        AND id NOT IN (SELECT value FROM json_each(?)))`, ...args, JSON.stringify(rows.map(row => row.id)))
    },
  }
}
