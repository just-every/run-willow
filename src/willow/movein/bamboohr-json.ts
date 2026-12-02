import { insist } from '../core'
import type { Table } from './tables'

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function decode(bytes: Uint8Array, error: string): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    insist(false, error)
  }
}

function table(name: string, headers: string[], records: Record<string, unknown>[]): Table {
  return {
    name,
    rows: [headers, ...records.map(row => headers.map(key => {
      const value = Object.hasOwn(row, key) ? row[key] : null
      if (value == null) return ''
      return typeof value === 'string' ? value : JSON.stringify(value)
    }))],
  }
}

/** GET /api/v1/custom-reports/{id}. Column keys survive renamed display labels. */
export function readBamboohrReport(bytes: Uint8Array, name: string) {
  const report = decode(bytes, 'bamboohr_report_json')
  insist(object(report) && Array.isArray(report.fields) && Array.isArray(report.data) &&
    Array.isArray(report.aggregations) && object(report.pagination), 'bamboohr_report_json')
  const { data, fields, pagination } = report
  const { current_page: page, total_pages: pages, total_records: count, next_page: next, prev_page: previous } = pagination
  insist((page === 1 || (page === 0 && count === 0)) && (pages === 1 || (pages === 0 && count === 0)) &&
    count === data.length && next == null && previous == null, 'bamboohr_report_incomplete', 400,
  { expectedRows: count, suppliedRows: data.length, currentPage: page, totalPages: pages })
  insist(report.aggregations.length === 0, 'bamboohr_report_aggregations')
  insist(fields.every(field => object(field) && typeof field.name === 'string' && field.name.trim()), 'bamboohr_report_fields')
  const names: string[] = fields.map(field => field.name)
  insist(new Set(names).size === names.length, 'bamboohr_report_duplicate_fields')
  insist(data.every(row => object(row) && Object.values(row).every(value => value === null || typeof value === 'string')), 'bamboohr_report_rows')
  // Include keys even if the source omitted them from the display column list.
  const headers = [...new Set([...names, ...data.flatMap(row => Object.keys(row))])]
  insist(new Set(headers.map(key => key.toLowerCase())).size === headers.length, 'bamboohr_report_duplicate_fields')
  return { sheet: table(name, headers, data), data }
}

/** GET /api/v1/employees/all/tables/{jobInfo|compensation}. */
export function readBamboohrHistory(bytes: Uint8Array, name: string) {
  const rows = decode(bytes, 'bamboohr_history_json')
  insist(Array.isArray(rows) && rows.every(object), 'bamboohr_history_json')
  const headers = [...new Set<string>(rows.flatMap(row => Object.keys(row)))]
  return { sheet: table(name, headers, rows), raw: rows }
}
