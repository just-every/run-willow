import type { Bindings } from '../../auth.server'
import { requirePermission, type Actor } from '../actor'
import { formatDate } from '../dates'
import { Input } from '../input'
import { formatPay } from '../money'
import { payrollRoster, type PayrollRosterIssue } from '../payroll'
import type { RosterPay } from '../payroll-sources'
import { field, form, h, hidden, page, select, table, tag } from './html'

const path = '/app/payroll/roster'
const employment = [{ value: 'active', label: 'Active' }, { value: 'former', label: 'Former' }]
const bases = [{ value: 'salary', label: 'Salary' }, { value: 'hourly', label: 'Hourly' }]
const issueLabels: Record<PayrollRosterIssue, string> = {
  missing_payroll_id: 'Missing payroll ID',
  duplicate_payroll_id: 'Payroll ID is shared by multiple people in this period',
  missing_willow_pay: 'Willow pay is missing',
  missing_evidence: 'Missing payroll observation',
  stale_evidence: 'Stale payroll observation',
}

export function payrollRosterUrl(start: string, end: string) {
  return `${path}?${new URLSearchParams({ periodStart: start, periodEnd: end })}`
}

const payText = (pay: RosterPay | null) => pay ? `${formatPay(pay.basis, pay.amountCents, pay.currency)} (${pay.currency})` : '—'

export async function payrollRosterPage(env: Bindings, actor: Actor, url: URL) {
  requirePermission(actor, 'payroll.handoff', 'pay.read')
  const start = url.searchParams.get('periodStart') ?? '', end = url.searchParams.get('periodEnd') ?? ''
  const report = start || end ? await payrollRoster(env, actor, Input.of({ periodStart: start, periodEnd: end })) : null
  return page('Pre-payday roster check', actor, h`
    <p class="back"><a href="/app/payroll">← Payroll</a></p><h1>Pre-payday roster check</h1>
    <p>Compare the salary or hourly rate and employment status in Willow with what payroll staff observed for this pay period.</p>
    <section class="card"><form method="get" action="${path}" class="row-form">
      ${field('Pay period start', 'periodStart', { type: 'date', value: start })}
      ${field('Pay period end', 'periodEnd', { type: 'date', value: end })}
      <button type="submit">Check roster</button>
    </form></section>
    ${report ? h`<section class="card">
      <h2>${formatDate(start)} – ${formatDate(end)}</h2>
      <p>${tag(report.status === 'matched' ? 'manual roster matched' : 'open')} · ${report.rows.filter(row => row.status === 'matched').length} of ${report.rows.length} employment records matched</p>
      <p>Willow shows employment status on the pay period’s last day and the pay in force through that day or the employee’s last day, whichever comes first.</p>
      ${report.rows.length ? table(['Person', 'Willow', 'Manual payroll observation', 'Result', 'Payroll action'], report.rows.map(row => [
        h`<a href="/app/people/${row.person}">${row.name}</a><br>${row.payrollId ?? 'Missing payroll ID'}<br>${formatDate(row.startDate)} – ${row.endDate ? formatDate(row.endDate) : 'Present'}`,
        h`${tag(row.willow.employmentStatus)}<br>${payText(row.willow.pay)}`,
        row.evidence ? h`${tag(row.evidence.employmentStatus)}<br>${payText(row.evidence.pay)}<br>Observed ${formatDate(row.evidence.observedOn)}` : '—',
        h`${tag(row.status)}${row.differences.includes('pay') ? h`<br>Pay differs` : ''}${row.differences.includes('employmentStatus') ? h`<br>Employment status differs` : ''}${row.issues.map(issue => h`<br>${issueLabels[issue]}`)}`,
        row.payrollId && !row.issues.includes('duplicate_payroll_id') ? h`<details><summary>Record observation</summary>
          ${form('payroll.roster.record', payrollRosterUrl(start, end), [
            hidden('periodStart', start), hidden('periodEnd', end), hidden('period', row.period),
            hidden('sourceRevision', row.sourceRevision), hidden('evidenceRevision', row.evidence?.id ?? ''),
            field('Observed on', 'observedOn', { type: 'date', value: actor.today }),
            select('Payroll employment status', 'employmentStatus', employment, '', { blank: 'Choose status' }),
            select('Payroll pay basis', 'payBasis', bases, '', { blank: 'Choose basis' }),
            field('Payroll amount', 'payAmount'), field('Payroll currency', 'currency', { hint: 'Three-letter currency code, such as USD.' }),
          ], 'Save observation', { secondary: true })}</details>` : h`<a href="/app/people/${row.person}">${row.payrollId ? 'Review payroll ID' : 'Add payroll ID'}</a>`,
      ])) : h`<p>No employment records overlap this pay period.</p>`}
    </section>` : ''}
  `, { current: '/app/payroll', url })
}
