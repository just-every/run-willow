import { insist } from '../core'
import type { ReportResult } from './execute'

const fold = (value: string) => value.normalize('NFKC').toLocaleLowerCase('en-US')

/** Search only cells already projected for the current reader. */
export function searchReportRows(report: ReportResult, params: URLSearchParams) {
  const query = (params.get('q') ?? '').trim()
  insist(query.length <= 200, 'report_search_too_long')
  const needle = fold(query)
  const rows = needle ? report.rows.filter(row => report.columns.some(({ key }) => {
    const value = row.cells[key]
    return value != null && !row.withheld.includes(key) && fold(value).includes(needle)
  })) : report.rows
  return { query, rows, totalRows: report.rows.length }
}
