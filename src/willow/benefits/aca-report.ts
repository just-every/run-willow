import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { insist, now, stmt } from '../core'
import { addDays, hours } from '../dates'
import { displayName } from '../people'
import type { BuiltinReport } from '../reporting/builtin-catalog'
import type { BuiltinResult, BuiltinRow } from '../reporting/builtin-result'
import { acaMonth, canMeasureAca } from './aca-hours'

const FULL_TIME_MINUTES = 130 * 60
const FTE_CAP_MINUTES = 120 * 60
const SOURCE_COLUMNS = {
  name: 'Employee',
  hoursOfService: 'Hours of service',
  classification: 'Monthly classification',
  fteHours: 'Hours counted toward FTE',
  sourceReference: 'Source reference',
  recordedAt: 'Recorded at (UTC)',
}
interface MonthlyCounts {
  month: string
  end_date: string
  full_time: number
  fte_minutes: number
  missing_hours: number
  erased_people: number
  recorded_through: number | null
}

interface SourceRow {
  person_id: string
  legal_name: string
  preferred_name: string | null
  minutes: number | null
  source_reference: string | null
  revision: string | null
  recorded_at: number | null
}

export interface AcaMonthResult {
  month: string
  status: 'complete' | 'incomplete' | 'open'
  fullTime: number | null
  fullTimeEquivalents: number | null
  workforce: number | null
  missingHours: number | null
  excludesErased: number
}

export interface AcaReportPeriod {
  month: string
  months: AcaMonthResult[]
}

const summarySql = `WITH RECURSIVE months(start_date) AS (
  SELECT ?1 UNION ALL SELECT date(start_date, '+1 month') FROM months WHERE substr(start_date,6,2) < '12'
), population AS (
  SELECT DISTINCT m.start_date, p.person_id FROM months m JOIN wl_periods p
    ON p.start_date < date(m.start_date, '+1 month') AND (p.end_date IS NULL OR p.end_date >= m.start_date)
  WHERE m.start_date < ?2
    AND NOT EXISTS (SELECT 1 FROM wl_erasure_requests r WHERE r.person_id = p.person_id AND r.receipt_id IS NOT NULL)
), retained_periods AS (
  SELECT erasure_id, json_extract(row_json, '$.start_date') AS start_date, json_extract(row_json, '$.end_date') AS end_date
  FROM wl_retained_records WHERE table_name = 'wl_periods'
)
SELECT substr(m.start_date,1,7) AS month,
  date(m.start_date, '+1 month', '-1 day') AS end_date,
  SUM(CASE WHEN h.minutes >= ?3 THEN 1 ELSE 0 END) AS full_time,
  SUM(CASE WHEN h.minutes < ?3 THEN MIN(h.minutes, ?4) ELSE 0 END) AS fte_minutes,
  COUNT(p.person_id) - COUNT(h.minutes) AS missing_hours,
  (SELECT COUNT(DISTINCT r.erasure_id) FROM retained_periods r
    WHERE m.start_date < ?2 AND r.start_date < date(m.start_date, '+1 month')
    AND (r.end_date IS NULL OR r.end_date >= m.start_date)) AS erased_people,
  MAX(h.recorded_at) AS recorded_through
FROM months m LEFT JOIN population p ON p.start_date = m.start_date
LEFT JOIN wl_aca_hours h ON h.month = substr(m.start_date,1,7) AND h.person_id = p.person_id
GROUP BY m.start_date ORDER BY m.start_date`

const sourcesSql = `SELECT p.id AS person_id, p.legal_name, p.preferred_name,
  h.minutes, h.source_reference, h.revision, h.recorded_at
FROM wl_people p LEFT JOIN wl_aca_hours h ON h.person_id = p.id AND h.month = ?1
WHERE ?1 < ?2 AND EXISTS (SELECT 1 FROM wl_periods e WHERE e.person_id = p.id
  AND e.start_date < date(?1 || '-01', '+1 month') AND (e.end_date IS NULL OR e.end_date >= ?1 || '-01'))
  AND NOT EXISTS (SELECT 1 FROM wl_erasure_requests r WHERE r.person_id = p.id AND r.receipt_id IS NOT NULL)
ORDER BY COALESCE(NULLIF(p.preferred_name,''), p.legal_name), p.id`

function monthResult(counts: MonthlyCounts, currentMonth: string): AcaMonthResult {
  const { month, full_time, fte_minutes, missing_hours, erased_people } = counts
  const open = month >= currentMonth
  const complete = !open && missing_hours === 0 && erased_people === 0
  const fte = Math.round(fte_minutes * 100 / FTE_CAP_MINUTES) / 100
  return {
    month, status: open ? 'open' : complete ? 'complete' : 'incomplete',
    fullTime: complete ? full_time : null,
    fullTimeEquivalents: complete ? fte : null,
    workforce: complete ? Math.round((full_time + fte) * 100) / 100 : null,
    missingHours: open ? null : missing_hours, excludesErased: erased_people,
  }
}

function sourceRow(row: SourceRow, asOf: string): BuiltinRow {
  const { person_id, minutes, source_reference, revision, recorded_at } = row
  const name = displayName(row)
  const fullTime = minutes !== null && minutes >= FULL_TIME_MINUTES
  const fteMinutes = minutes === null ? null : fullTime ? 0 : Math.min(minutes, FTE_CAP_MINUTES)
  return {
    personId: person_id, name, source: `/app/people/${encodeURIComponent(person_id)}?asOf=${asOf}`,
    cells: {
      name,
      hoursOfService: minutes === null ? null : hours(minutes),
      classification: minutes === null ? 'Missing hours' : fullTime ? 'Full-time' : 'Non-full-time',
      fteHours: fteMinutes === null ? null : hours(fteMinutes),
      sourceReference: source_reference,
      recordedAt: recorded_at === null ? null : new Date(recorded_at).toISOString(),
    },
    withheld: [],
    measures: { hoursOfServiceMinutes: minutes, fteMinutes },
    acaRevision: revision,
  }
}

export async function runAcaReport(env: Bindings, actor: Actor, report: BuiltinReport, input: URL | { month?: string }): Promise<BuiltinResult> {
  insist(canMeasureAca(actor), 'forbidden', 403)
  const entries = input instanceof URL ? [...input.searchParams] : Object.entries(input)
  insist(entries.length <= 1 && entries.every(([key, value]) => key === 'month' && typeof value === 'string'), 'unexpected_builtin_option')
  const currentMonth = actor.today.slice(0, 7)
  const month = acaMonth(entries[0]?.[1] ?? addDays(currentMonth + '-01', -1).slice(0, 7))
  insist(month <= currentMonth, 'invalid_aca_month')
  const year = month.slice(0, 4)
  const [summary, sources] = await env.DB.batch([
    stmt(env, summarySql, year + '-01-01', currentMonth + '-01', FULL_TIME_MINUTES, FTE_CAP_MINUTES),
    stmt(env, sourcesSql, month, currentMonth),
  ])
  const monthly = summary.results as MonthlyCounts[]
  const selected = monthly.find(row => row.month === month)!
  const asOf = month === currentMonth ? actor.today : selected.end_date
  const months = monthly.map(row => monthResult(row, currentMonth))
  return {
    id: report.id, name: report.name, description: report.description, asOf,
    scope: 'Employer-wide employment records',
    definition: { name: report.name, columns: [...report.columns], asOf, from: year + '-01-01', to: year + '-12-31', department: '', location: '', status: report.status },
    excludesErased: selected.erased_people,
    generatedAt: now(),
    columns: Object.entries(SOURCE_COLUMNS).map(([key, label]) => ({ key, label })),
    rows: (sources.results as SourceRow[]).map(row => sourceRow(row, asOf)),
    totals: {},
    sourceFreshness: { recordedThrough: monthly.reduce((latest, row) => Math.max(latest, row.recorded_through ?? 0), 0) || null },
    notes: report.calculation,
    aca: { month, months },
  }
}
