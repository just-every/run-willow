import type { Bindings } from '../../auth.server'
import { stmt, type Row } from '../core'
import { addDays, daysBetween } from '../dates'
import { displayName } from '../people'
import { spentFromCarryover, vested, type LedgerRow } from './balances'
import { datedRule, workingTerms, type PolicyContext } from './calendar'
import { settleCarryoverPools, type CarryoverPool, type Post } from './carryover'
import { calculateAccrualDay, legacyEarnedMinutes } from './engine'
import { validateRules, type LeaveRules } from './rules'

interface Version {
  id: string
  version: number
  status: 'draft' | 'approved'
  name: string
  summary: string
  negativeLimitMinutes: number
  weeks: number
  rules: LeaveRules | null
}
interface ImpactPeriod extends Row {
  id: string
  person_id: string
  start_date: string
  end_date: string | null
  employment_type: string
  account_id: string | null
  policy_version_id: string | null
  opening_status: 'approved' | 'proposed' | null
  accrued_through: string | null
  pending_minutes: number | null
}
interface Rate {
  eligible: boolean
  reason: string | null
  locationId: string | null
  scheduleId: string | null
  weeklyMinutes: number
  annualMinutes: number
  tierMonths: number | null
  cadence: LeaveRules['cadence'] | 'range' | null
  capMinutes: number | null
  carryoverCapMinutes: number | null
  carryoverExpiresOn: string | null
}
export interface RateSpan extends Rate { from: string; through: string }

function project(context: PolicyContext, period: ImpactPeriod, current: Version | undefined, candidate: Version | undefined,
  from: string, through: string, startingLedger: LedgerRow[], startingPools: CarryoverPool[]) {
  const first = period.start_date > from ? period.start_date : from
  const last = period.end_date && period.end_date < through ? period.end_date : through
  const lastBaselineDay = addDays(first, -1)
  const accrued = period.opening_status === 'approved' ? period.accrued_through : null
  const unposted = accrued ? addDays(accrued, 1) : first
  const backlog = Boolean(accrued && daysBetween(accrued, from) > 366)
  const ledger = [...startingLedger], pools = startingPools.map(pool => ({ ...pool }))
  const state = { pending_minutes: period.pending_minutes ?? 0 }
  const timeline: RateSpan[] = []
  const carryover: (Row & { date: string })[] = []
  let accrualMinutes = 0, legacyFraction = 0, lastRate = ''
  const post: Post = (date, event, minutes) => {
    if (!minutes) return null
    const id = `projection-${ledger.length}`
    ledger.push({ id, event, kind: event === 'accrual' ? 'accrual' : 'adjustment', effective_date: date, minutes })
    if (date >= first && event === 'accrual') accrualMinutes += minutes
    return id
  }
  const start = !backlog && unposted < first ? unposted : first
  for (let date = start; date <= last; date = addDays(date, 1)) {
    const version = date < first ? current : candidate
    const rules = version?.rules
    const selected = rules ? datedRule(rules, context, date) : null
    const working = selected ?? workingTerms(context, date)
    const reason = selected ? selected.reason : !version ? 'policy_unavailable'
      : !working.terms ? 'missing_terms' : !context.schedules.has(working.terms.schedule_id) && version.weeks ? 'missing_schedule' : null
    const rate: Rate = {
      eligible: !reason, reason, locationId: working.terms?.location_id ?? null, scheduleId: working.terms?.schedule_id ?? null,
      weeklyMinutes: working.weeklyMinutes, annualMinutes: selected?.annualMinutes ?? (version?.weeks ?? 0) / 100 * working.weeklyMinutes,
      tierMonths: selected?.tier.afterMonths ?? null, cadence: rules?.cadence ?? (version ? 'range' : null), capMinutes: selected?.variant.capMinutes ?? null,
      carryoverCapMinutes: selected?.variant.carryover.capMinutes ?? null, carryoverExpiresOn: selected?.variant.carryover.expiresOn ?? null,
    }
    if (date >= first) {
      const key = JSON.stringify(rate)
      if (lastRate === key) timeline[timeline.length - 1].through = date
      else timeline.push({ from: date, through: date, ...rate })
      lastRate = key
    }
    if (backlog || date < unposted || !version) continue
    if (rules) {
      const result = calculateAccrualDay(date, version.id, rules, context, state, ledger, pools, post)
      if (date >= first) carryover.push(...result.carryoverEvents.map(event => ({ ...event, date })))
    } else {
      legacyFraction += legacyEarnedMinutes(version.weeks, rate.weeklyMinutes)
      // A manual legacy accrual rounds once per range. Close that range early
      // only when structured rules take over and need the resulting balance.
      if (date === last || (date === lastBaselineDay && candidate?.rules)) {
        post(date, 'accrual', Math.max(0, Math.round(legacyFraction + state.pending_minutes)), '')
        legacyFraction = 0
        state.pending_minutes = 0
      }
    }
  }
  if (!backlog && candidate && pools.length) {
    // Carryover can expire after earning stops on the last employment day.
    const firstSettlement = last < through ? addDays(last, 1) : through
    for (let date = firstSettlement; date <= through; date = addDays(date, 1)) {
      const result = settleCarryoverPools(date, candidate.id, ledger, pools, post)
      carryover.push(...result.events.map(event => ({ ...event, date })))
    }
  }
  const pool = pools.find(pool => pool.year === through.slice(0, 4))
  const carryoverMinutes = pool && (!pool.expires_on || through <= pool.expires_on)
    ? Math.max(0, pool.initial_minutes - spentFromCarryover(ledger, pool.year, through)) : 0
  return {
    policyVersion: candidate?.version ?? null, timeline, carryover,
    accrualMinutes: backlog ? null : accrualMinutes,
    vestedMinutes: backlog ? null : vested(ledger, through),
    carryoverMinutes: backlog ? null : carryoverMinutes,
    pendingMinutes: backlog || (accrued !== null && accrued > through) ? null : Math.max(0, Math.round(state.pending_minutes)),
  }
}

export async function policyImpact(env: Bindings, id: string, from: string, through: string) {
  const inWindow = 'e.start_date <= ? AND (e.end_date IS NULL OR e.end_date >= ?)'
  const accountSource = `JOIN wl_leave_accounts a ON a.id = x.account_id
    JOIN wl_periods e ON e.id = a.period_id WHERE a.policy_id = (SELECT policy_id FROM wl_policy_versions WHERE id = ?) AND a.opening_status = 'approved' AND ${inWindow}`
  const results = await env.DB.batch([
    stmt(env, `SELECT v.id, v.version, v.status, p.name, v.summary, v.negative_limit_minutes, v.accrual_weeks_hundredths AS weeks, r.rules_json
      FROM wl_policy_versions v JOIN wl_leave_policies p ON p.id = v.policy_id LEFT JOIN wl_leave_policy_rules r ON r.version_id = v.id
      WHERE v.policy_id = (SELECT policy_id FROM wl_policy_versions WHERE id = ?) AND (v.id = ? OR v.status = 'approved') ORDER BY v.version DESC`, id, id),
    stmt(env, `SELECT e.id, e.person_id, e.start_date, e.end_date, e.employment_type, p.legal_name, p.preferred_name,
      a.id AS account_id, a.policy_version_id, a.opening_status, a.accrued_through, s.pending_minutes
      FROM wl_periods e JOIN wl_people p ON p.id = e.person_id
      LEFT JOIN wl_leave_accounts a ON a.period_id = e.id AND a.policy_id = (SELECT policy_id FROM wl_policy_versions WHERE id = ?)
      LEFT JOIN wl_leave_accrual_state s ON s.account_id = a.id WHERE ${inWindow} ORDER BY p.id, e.start_date`, id, through, from),
    stmt(env, `SELECT t.id, t.period_id, t.effective_from, t.location_id, t.schedule_id FROM wl_terms t
      JOIN wl_periods e ON e.id = t.period_id WHERE t.status = 'active' AND t.effective_from <= ? AND ${inWindow} ORDER BY t.effective_from, t.id`, through, through, from),
    stmt(env, 'SELECT * FROM wl_schedules'),
    stmt(env, 'SELECT id, name FROM wl_locations ORDER BY id'),
    stmt(env, `SELECT x.account_id, x.id, x.kind, x.minutes, x.effective_date, event.event FROM wl_ledger x
      LEFT JOIN wl_leave_policy_events event ON event.ledger_id = x.id ${accountSource} AND x.effective_date <= ?`, id, through, from, through),
    stmt(env, `SELECT x.account_id, x.year, x.initial_minutes, x.expires_on, x.expired_minutes, x.settled FROM wl_leave_carryover_pools x
      ${accountSource} AND x.year <= ? ORDER BY x.year`, id, through, from, through.slice(0, 4)),
  ])
  const [versions, periods, terms, schedules, locations, ledger, pools] = results.map(result => result.results as Row[])
  const policies: Version[] = versions.map(row => ({ id: row.id, version: row.version, status: row.status, name: row.name, summary: row.summary, negativeLimitMinutes: row.negative_limit_minutes, weeks: row.weeks, rules: validateRules(row.rules_json) }))
  const draft = policies.find(version => version.id === id)
  if (!draft || draft.status !== 'draft') return null
  const latest = policies.find(version => version.status === 'approved')
  const byKey = <T,>(rows: T[], key: (row: T) => string) => rows.reduce((groups, row) => {
    const value = key(row), group = groups.get(value)
    if (group) group.push(row)
    else groups.set(value, [row])
    return groups
  }, new Map<string, T[]>())
  const termsByPeriod = byKey(terms, term => term.period_id)
  const ledgerByAccount = byKey(ledger as (LedgerRow & { account_id: string })[], row => row.account_id)
  const poolsByAccount = byKey(pools as (CarryoverPool & { account_id: string })[], row => row.account_id)
  const scheduleMap = new Map(schedules.map(schedule => [schedule.id, schedule]))
  const locationNames = Object.fromEntries(locations.map(location => [location.id, location.name])) as Record<string, string>
  const people = (periods as ImpactPeriod[]).flatMap(period => {
    const context = { period, terms: termsByPeriod.get(period.id) ?? [], schedules: scheduleMap }
    const currentVersion = policies.find(version => version.id === period.policy_version_id) ?? latest
    const startingLedger = ledgerByAccount.get(period.account_id ?? '') ?? []
    const startingPools = poolsByAccount.get(period.account_id ?? '') ?? []
    const { policyVersion: baseline, ...current } = project(context, period, currentVersion, currentVersion, from, through, startingLedger, startingPools)
    const { policyVersion: proposedVersion, ...proposed } = project(context, period, currentVersion, draft, from, through, startingLedger, startingPools)
    const issues = [...new Set([...current.timeline, ...proposed.timeline].flatMap(span => {
      if (span.reason === 'missing_terms') return ['missing_terms']
      if (span.reason === 'missing_schedule' || (span.eligible && !span.scheduleId)) return ['missing_schedule']
      return []
    }))]
    if (current.accrualMinutes === null) issues.push('accrual_backlog')
    if (JSON.stringify(current) === JSON.stringify(proposed) && !issues.length) return []
    return [{
      person: period.person_id, name: displayName(period), period: period.id, startDate: period.start_date, endDate: period.end_date,
      employmentType: period.employment_type, account: period.account_id, openingStatus: period.opening_status, accruedThrough: period.accrued_through,
      issues, current: { policyVersion: baseline, ...current }, proposed: { policyVersion: proposedVersion, ...proposed },
    }]
  }).sort((a, b) => a.name.localeCompare(b.name) || a.startDate.localeCompare(b.startDate) || a.person.localeCompare(b.person))
  return { version: id, name: draft.name, draftSummary: draft.summary, negativeLimitMinutes: draft.negativeLimitMinutes, draftVersion: draft.version, from, through, people, periodCount: periods.length, locationNames }
}
