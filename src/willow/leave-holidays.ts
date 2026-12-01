import type { Bindings } from '../auth.server'
import { requirePermission, type Actor } from './actor'
import { all, commit, guard, stmt } from './core'
import { requireDate } from './dates'
import type { Input } from './input'
import { liveLeaveActor } from './leave-projection'

export const companyHolidays = (env: Bindings, start: string, end: string) =>
  all<{ date: string; name: string }>(env, 'SELECT date, name FROM wl_company_holidays WHERE date BETWEEN ? AND ? ORDER BY date', start, end)

export async function saveHoliday(env: Bindings, actor: Actor, input: Input) {
  const live = await liveLeaveActor(env, actor)
  requirePermission(live.actor, 'leave.manage')
  const date = requireDate(input.text('date', { max: 10 }), 'invalid_holiday_date')
  const name = input.text('name', { max: 100 })
  await commit(env, [
    ...live.guards,
    stmt(env, 'INSERT INTO wl_company_holidays (date, name) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET name = excluded.name', date, name),
  ], { actor: actor.id, action: 'leave.holiday.save', subject: date, detail: { name } })
  return { date, name }
}

export async function removeHoliday(env: Bindings, actor: Actor, input: Input) {
  const live = await liveLeaveActor(env, actor)
  requirePermission(live.actor, 'leave.manage')
  const date = requireDate(input.text('date', { max: 10 }), 'invalid_holiday_date')
  await commit(env, [
    ...live.guards,
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_company_holidays WHERE date = ?)', date),
    stmt(env, 'DELETE FROM wl_company_holidays WHERE date = ?', date),
  ], { actor: actor.id, action: 'leave.holiday.remove', subject: date })
  return { date }
}

export type LeaveDay = { date: string; minutes: number; schedule: string | null; holiday?: string }

export const holidayDates = (days: Pick<LeaveDay, 'date' | 'holiday'>[]) => days.filter(day => day.holiday).map(day => day.date)

export const sameHolidayDates = (dates: string[], holidays: { date: string }[]) =>
  dates.length === holidays.length && dates.every((date, index) => date === holidays[index].date)

/** Fence the dated holiday inputs in the same batch as the leave ledger writes. */
export const holidayFence = (env: Bindings, start: string, end: string, dates: string[]) =>
  guard(env, 'stale', '(SELECT json_group_array(date) FROM (SELECT date FROM wl_company_holidays WHERE date BETWEEN ? AND ? ORDER BY date)) = ?', start, end, JSON.stringify(dates))
