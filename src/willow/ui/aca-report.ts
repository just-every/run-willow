import type { Actor } from '../actor'
import { ACA_MONTH_COLUMNS, acaMonthRows, acaSourceFreshness } from '../benefits/aca-format'
import { ACA_HOURS_ACTION } from '../benefits/aca-hours'
import type { AcaReportPeriod } from '../benefits/aca-report'
import type { BuiltinResult } from '../reporting/builtin-result'
import { field, form, h, hidden, page, table } from './html'

export function acaReportPage(actor: Actor, result: BuiltinResult, period: AcaReportPeriod, url: URL) {
  const library = '/app/reports/library', path = `${library}/${result.id}`
  const query = `?month=${period.month}`, returnTo = path + query
  const currentMonth = actor.today.slice(0, 7)
  const monthly = acaMonthRows(period)
  const rows = result.rows.map(row => [
    ...result.columns.map(column => column.key === 'name' ? h`<a href="${row.source}">${row.name}</a>` : row.cells[column.key] ?? '—'),
    h`<details><summary>${row.acaRevision ? 'Correct' : 'Record'} hours for ${row.name}</summary>
      ${form(ACA_HOURS_ACTION, returnTo, [
        hidden('month', period.month), hidden('person', row.personId), hidden('revision', row.acaRevision ?? ''),
        field('Hours of service', 'hours', { value: row.cells.hoursOfService, hint: 'Enter credited hours, including zero when confirmed.' }),
        field('Source reference', 'sourceReference', { value: row.cells.sourceReference, hint: 'Use a payroll or time record reference.' }),
      ], 'Save hours')}</details>`,
  ])
  return page(result.name, actor, h`
    <p class="back"><a href="${library}">← Report library</a></p>
    <header class="page-head"><h1>${result.name}</h1><p>${result.description}</p></header>
    <form method="get" action="${path}">
      ${field('Reporting month', 'month', { type: 'month', value: period.month, hint: 'Select a month to view its year and employee inputs.' })}
      <button type="submit">View report</button>
    </form>
    <p class="actions">
      <a class="button secondary" href="${path}.csv${query}">Download CSV</a>
      <a class="button secondary" href="${path}.xlsx${query}">Download XLSX</a>
      <a href="/api/willow/builtin-reports/${result.id}${query}">JSON record</a>
    </p>
    <section class="card"><h2>Monthly totals for ${period.month.slice(0, 4)}</h2>
      ${table(ACA_MONTH_COLUMNS, monthly.map(([month, ...measures]) => [
        month <= currentMonth ? h`<a href="${path}?month=${month}"${month === period.month ? h` aria-current="true"` : ''}>${month}</a>` : month,
        ...measures,
      ]))}
      <p>${result.notes}</p>
      <p>Latest hours entry (UTC) · ${acaSourceFreshness(result.sourceFreshness.recordedThrough)}</p>
    </section>
    <section class="card"><h2>Employee hours for ${period.month}</h2>
      ${rows.length ? table([...result.columns.map(column => column.label), 'Update hours'], rows)
        : h`<p>${period.month === currentMonth ? 'Hours can be recorded after the month closes.' : 'No employee records overlap this month.'}</p>`}
    </section>`, { current: library, url })
}
