import { insist, WillowError } from '../core'
import { canonicalJson, sha256, type Json } from '../../modules/import-kit/src/d1/index'
import { readCsv } from './tables'
import { readBamboohrHistory } from './bamboohr-json'

export const HISTORY_FILES = { jobHistory: 'Job', compensationHistory: 'Compensation' } as const
export type HistoryKind = keyof typeof HISTORY_FILES
export const historyKinds = Object.keys(HISTORY_FILES) as HistoryKind[]

const identity = {
  id: ['employeeid', 'eeid'],
  employeeNumber: ['employeenumber', 'employeeno', 'employee'],
  date: ['date', 'effectivedate', 'effectivefrom', 'startdate'],
}
const jobFields = {
  jobTitle: ['jobtitle'],
  department: ['department'],
  location: ['location'],
  supervisor: ['supervisoreid', 'supervisorid', 'managerid', 'reportstoid'],
  reportsTo: ['reportsto', 'reportingto', 'supervisor', 'manager'],
}
const payFields = {
  rate: ['rate', 'payrate'],
  type: ['type', 'paytype'],
  paidPer: ['paidper', 'payper'],
  currency: ['currency', 'currencycode'],
}

export interface HistoryRow {
  kind: HistoryKind
  key: string | null
  date: string | null
  cells: Record<string, string>
  extraCells: string[]
  values: Record<string, string>
  location: { artifact: string; row: number }
  sourceId: string
  error?: string
  duplicate?: boolean
}

export function readHistory(
  file: { filename: string; bytes: Uint8Array }, kind: HistoryKind,
  employeeKey: (id: string, number: string) => string | null,
  date: (value: string) => string | null,
) {
  const { filename, bytes } = file
  const json = /\.json$/i.test(filename)
  insist(json || /\.csv$/i.test(filename), 'history_csv_required')
  const native = json ? readBamboohrHistory(bytes, filename) : null
  const [header = [], ...data] = (native?.sheet ?? readCsv(bytes, filename)).rows
  if (json && !data.length) return { rows: [], unmapped: [] }
  const fields = { ...identity, ...(kind === 'jobHistory' ? jobFields : payFields) }
  const normal = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
  const headings = header.map(normal)
  // JSON always uses id for the table row. CSV can use it for the employee.
  const rowIdIsMetadata = json || headings.some(name => identity.id.includes(name))
  const columns = headings.map(name => name === 'id' && !rowIdIsMetadata ? 'id'
    : Object.entries(fields).find(([, aliases]) => aliases.includes(name))?.[0])
  const labels = header.map((name, index) => name.trim() || `column ${index + 1}`)
  const recognized = columns.filter(Boolean)
  const required = kind === 'jobHistory' ? ['date', 'jobTitle'] : ['date', 'rate', 'type']
  if (new Set(labels.map(label => label.toLowerCase())).size !== labels.length ||
      new Set(recognized).size !== recognized.length || !required.every(name => recognized.includes(name)) ||
      (!recognized.includes('id') && !recognized.includes('employeeNumber'))) {
    throw new WillowError('history_headers', 400, { file: filename, needs: [json ? 'employeeId or employeeNumber' : 'id or employeeNumber', ...required] })
  }
  const rows = data.map((cells, index): HistoryRow => {
    const values = Object.fromEntries(columns.flatMap((field, column) => field ? [[field, (cells[column] ?? '').trim()]] : []))
    // BambooHR table rates may be currency objects. Keep the original cells
    // for provenance and pass the decimal and its code through the scalar validator.
    const raw = native?.raw[index]
    if (raw && kind === 'compensationHistory') {
      const rate = raw[header[columns.indexOf('rate')]]
      if (rate && typeof rate === 'object' && !Array.isArray(rate) && Object.keys(rate).length === 2 &&
          'currency' in rate && typeof rate.currency === 'string' && /^[A-Z]{3}$/i.test(rate.currency) &&
          'value' in rate && typeof rate.value === 'string' && /^\d+(?:\.\d+)?$/.test(rate.value)) {
        values.rate = `${rate.value} ${rate.currency}`
      }
    }
    const key = employeeKey(values.id, values.employeeNumber)
    const effectiveFrom = date(values.date)
    const row = index + 2
    const extraCells = cells.slice(header.length)
    return {
      kind, key, date: effectiveFrom, values,
      cells: Object.fromEntries(labels.map((name, column) => [name, cells[column] ?? ''])), extraCells,
      location: { artifact: filename, row },
      sourceId: typeof raw?.id === 'string' && raw.id
        ? canonicalJson([key ?? (values.id ? `id:${values.id}` : `number:${values.employeeNumber ?? ''}`), `row:${raw.id}`])
        : key && effectiveFrom ? canonicalJson([key, effectiveFrom]) : `row:${row}`,
      ...(extraCells.length ? { error: 'more cells than headings; align the export columns and preview again' } : {}),
    }
  })
  return { rows, unmapped: labels.filter((_, index) => !columns[index] && !(json && header[index] === 'id')) }
}

export type ImportedPay = {
  basis: 'salary' | 'hourly' | 'unknown'
  amountCents: number | null
  currency: string
}

export function historyPay(values: HistoryRow['values'], defaultCurrency: string): ImportedPay | null {
  const type = values.type.toLowerCase(), per = values.paidPer?.toLowerCase()
  const basis = type === 'salary' && (!per || ['year', 'annual', 'annually', 'yearly'].includes(per)) ? 'salary'
    : type === 'hourly' && (!per || ['hour', 'hourly'].includes(per)) ? 'hourly' : null
  const rate = values.rate.toUpperCase().match(/^(?:([A-Z]{3})\s+)?([$€£])?\s*(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?(?:\s+([A-Z]{3}))?$/)
  if (!basis || !rate) return null
  const [, prefix, symbol, whole, fractional = '', suffix] = rate
  const symbolCurrency = symbol === '€' ? 'EUR' : symbol === '£' ? 'GBP' : undefined
  const explicit = values.currency?.toUpperCase()
  const currency = explicit || prefix || suffix || symbolCurrency || defaultCurrency
  if (!/^[A-Z]{3}$/.test(currency) || [explicit, prefix, suffix, symbolCurrency].some(code => code && code !== currency)) return null
  if (symbol === '$' && !new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
    .formatToParts(0).some(part => part.type === 'currency' && part.value === '$')) return null
  const amountCents = Number(whole.replace(/,/g, '')) * 100 + Number(fractional.padEnd(2, '0'))
  return Number.isSafeInteger(amountCents) ? { basis, amountCents, currency } : null
}

// History rows share the employment target. Only its reconciled native
// revision establishes that the component row reached Willow.
export const INCLUDED_HISTORY = 'Included in the dated employment versions for this person.'
type ReceiptRow = { kind: string; sourceId: string; status: string; reason?: string }
export function reconcileHistory(rows: ReceiptRow[]) {
  const periods = new Map(rows.filter(row => row.kind === 'employment').map(row => [row.sourceId, row]))
  return rows.map(row => {
    if (row.kind !== 'jobHistory' && row.kind !== 'compensationHistory') return row
    if (row.reason !== INCLUDED_HISTORY) return { ...row, carried: false }
    // Both the original dated source ID and the native table row ID start
    // with the resolved employee key. Repeated identities have an ordinal.
    const [employeeKey] = JSON.parse(row.sourceId.replace(/:duplicate:\d+$/, ''))
    const employmentSourceId = `employment:${employeeKey}`
    const period = periods.get(employmentSourceId)
    const carried = period?.status === 'present'
    return { ...row, employmentSourceId, carried, reason: carried ? row.reason
      : `Dated history could not be confirmed against ${employmentSourceId}: ${period?.reason ?? period?.status ?? 'missing employment record'}` }
  })
}

export const HISTORY_REASON = {
  jobHistory: 'Job history imported from BambooHR',
  compensationHistory: 'Compensation history imported from BambooHR',
  both: 'Job and compensation history imported from BambooHR',
}

export type ImportedJob = {
  jobTitle: string
  departmentId: string | null
  locationId: string | null
  managerPersonId: string | null
}

export type HistoryVersion = ImportedJob & {
  id: string
  effectiveFrom: string
  scheduleId: string | null
  reason: string
  status: string
  basis: ImportedPay['basis']
  amountCents: number | null
  currency: string
}

// One storage image for the individual period guard and Base's bulk fence.
// Key order matches canonicalJson. This data stays in private import custody.
const historyColumns = {
  amountCents: 'p.amount_cents', basis: 'p.pay_basis', currency: 'p.currency',
  departmentId: 't.department_id', effectiveFrom: 't.effective_from', id: 't.id',
  jobTitle: 't.job_title', locationId: 't.location_id', managerPersonId: 't.manager_person_id',
  reason: 't.reason', scheduleId: 't.schedule_id', status: 't.status',
} satisfies Record<keyof HistoryVersion, string>

export const historyImage = (period: string, start: string) => `(
  SELECT json_group_array(json_object(${Object.entries(historyColumns).map(([key, column]) => `'${key}', ${column}`).join(', ')})
    ORDER BY t.effective_from, t.id)
  FROM wl_terms t LEFT JOIN wl_term_pay p ON p.term_id = t.id
  WHERE t.period_id = ${period} AND t.origin = 'import' AND t.effective_from <> ${start}
)`

/** A stable link from the employment source to its component rows, including
 * rows that could become valid after a source correction. */
export function historyFingerprint(rows: HistoryRow[]): Json {
  return [...new Set(rows.map(row => sha256(canonicalJson([row.kind, row.values, ...(row.extraCells.length ? [row.extraCells] : [])]))))].sort()
}

/** One event of each kind per day. Conflicting source rows have no winner. */
export function historyEvents<T>(
  rows: HistoryRow[], kind: HistoryKind, start: string, end: string | null,
  map: (row: HistoryRow) => T | null, invalid: string,
) {
  const byDate = new Map<string, { row: HistoryRow; value: T }[]>()
  for (const row of rows) {
    if (row.kind !== kind || row.error) continue
    const date = row.date
    if (!date || date < start || (end && date > end)) {
      row.error = !date ? 'missing or unreadable effective date' : 'effective date is outside the imported employment period'
      continue
    }
    const value = map(row)
    if (!value) { row.error = invalid; continue }
    const group = byDate.get(date) ?? []
    group.push({ row, value })
    byDate.set(date, group)
  }
  const events = new Map<string, T>()
  for (const [date, group] of byDate) {
    const first = canonicalJson(group[0].value)
    if (group.some(item => canonicalJson(item.value) !== first)) {
      for (const item of group) item.row.error = 'conflicting history rows for the same employee and date'
    } else {
      events.set(date, group[0].value)
      for (const item of group.slice(1)) item.row.duplicate = true
    }
  }
  return events
}

/** Write a complete native snapshot on the union of job and pay dates. */
export function historyTimeline(
  period: string, start: string, scheduleId: string | null, job: ImportedJob, pay: ImportedPay,
  jobs: Map<string, ImportedJob>, payChanges: Map<string, ImportedPay>,
): HistoryVersion[] {
  return [...new Set([start, ...jobs.keys(), ...payChanges.keys()])].sort().map(effectiveFrom => {
    const nextJob = jobs.get(effectiveFrom), nextPay = payChanges.get(effectiveFrom)
    job = nextJob ?? job
    pay = nextPay ?? pay
    return {
      id: sha256(effectiveFrom === start ? `${period}:terms` : `${period}:terms:${effectiveFrom}`),
      effectiveFrom, ...job, scheduleId, ...pay, status: 'active',
      reason: nextJob && nextPay ? HISTORY_REASON.both : nextJob ? HISTORY_REASON.jobHistory
        : nextPay ? HISTORY_REASON.compensationHistory : 'Imported from BambooHR',
    }
  })
}
