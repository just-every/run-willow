import type { AcaReportPeriod } from './aca-report'

export const ACA_MONTH_COLUMNS = ['Month', 'Status', 'Full-time employees', 'Full-time equivalents', 'Combined workforce', 'Employees missing hours', 'Erased employees excluded']

export function acaMonthRows(period: AcaReportPeriod) {
  return period.months.map(row => [
    row.month,
    { complete: 'Complete', incomplete: 'Incomplete', open: 'Month not closed' }[row.status],
    String(row.fullTime ?? 'Unknown'),
    String(row.fullTimeEquivalents ?? 'Unknown'),
    String(row.workforce ?? 'Unknown'),
    String(row.missingHours ?? 'Unknown'),
    String(row.excludesErased),
  ])
}

export const acaSourceFreshness = (recordedThrough: number | null) =>
  recordedThrough === null ? 'No hours recorded for this year' : new Date(recordedThrough).toISOString()
