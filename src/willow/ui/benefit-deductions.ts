import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { formatDate } from '../dates'
import { plainMoney } from '../money'
import { payrollDeductions } from '../payroll'
import { field, form, h, hidden, page, select, table, tag, when } from './html'

const path = '/app/payroll/deductions'

export async function payrollDeductionsPage(env: Bindings, actor: Actor, url: URL) {
  const { canApprove, canReview, currency, timezone, rules, people, reviews, preview } = await payrollDeductions(env, actor, url)
  const deductions = new Map<string, { value: string; label: string }>()
  for (const rule of rules) {
    const key = `${rule.person}:${rule.code}`
    if (!deductions.has(key)) deductions.set(key, { value: rule.id, label: `${rule.name} · ${rule.code}` })
  }
  const selected = preview ? deductions.get(`${preview.person}:${preview.code}`)?.value : undefined
  const status = { awaiting_preview: 'Awaiting payroll preview', mismatch: 'Open mismatch', matched: 'Matched' }
  const body = h`
    ${canReview ? h`<p class="back"><a href="/app/payroll">← Payroll</a></p>` : ''}
    <h1>Benefit deductions</h1>
    ${canApprove ? h`<section class="card"><h2>Approve a deduction rule</h2>
      <p>A rule applies from its effective date until the next rule for the same employee and deduction code. Approve a zero amount to stop a deduction.</p>
      ${people.length ? form('benefits.deduction.approve', path, [
        select('Employee', 'person', people.map(person => ({ value: person.id, label: person.name })), '', { blank: 'Select employee' }),
        field('Deduction code', 'code'), field('Effective from', 'effectiveFrom', { type: 'date' }),
        field(`Full-period deduction (${currency})`, 'amount'),
      ], 'Approve rule', { layout: 'row-form' }) : h`<p>Add an employee before approving a deduction rule.</p>`}
    </section>` : ''}
    ${canReview ? h`<section class="card"><h2>Preview an expected deduction</h2>
      <p>Willow prorates approved amounts by calendar day across the selected pay period.</p>
      ${deductions.size ? h`<form method="get" action="${path}" class="row-form">
        ${select('Employee and deduction', 'rule', [...deductions.values()], selected, { blank: 'Select deduction' })}
        ${field('Pay period start', 'periodStart', { type: 'date', value: preview?.periodStart ?? '' })}
        ${field('Pay period end', 'periodEnd', { type: 'date', value: preview?.periodEnd ?? '' })}
        <button type="submit">Preview deduction</button>
      </form>` : h`<p>HR needs to approve a deduction rule first.</p>`}
      ${preview ? h`<h3>${preview.name} · ${preview.code}</h3>
        <p><strong>Expected deduction ${plainMoney(preview.expectedCents, preview.currency)}</strong> over ${preview.days} calendar days.</p>
        ${table(['From', 'Days', 'Approved full-period amount'], preview.segments.map(segment => [
          formatDate(segment.from), segment.days, plainMoney(segment.amountCents, preview.currency),
        ]))}
        ${form('payroll.deduction.review', path, [
          hidden('rule', preview.rule), hidden('periodStart', preview.periodStart), hidden('periodEnd', preview.periodEnd),
          hidden('fingerprint', preview.fingerprint),
        ], 'Open review')}
      ` : ''}
    </section>
    <h2>Payroll reviews</h2>
    <p>Enter the amount and reference from your payroll preview. Willow assigns follow-up to the person who opened the review.</p>
    ${reviews.length ? reviews.map(review => h`<section class="card" id="${review.id}">
      <div class="title-row"><h3>${review.name} · ${review.code}</h3>${tag(status[review.status])}</div>
      <p>${formatDate(review.periodStart)} – ${formatDate(review.periodEnd)}</p>
      <dl><dt>Approved amount when reviewed</dt><dd>${plainMoney(review.expectedCents, review.currency)}</dd>
        <dt>Latest recorded preview</dt><dd>${review.observations.length ? plainMoney(review.observations[0].amountCents, review.currency) : 'Awaiting amount'}</dd>
        <dt>Opened by</dt><dd>${review.assignee.name}</dd></dl>
      ${review.status === 'mismatch' ? h`<p>Check the deduction in payroll and record the corrected preview amount with its new reference.</p>` : ''}
      ${form('payroll.deduction.record', path, [
        hidden('review', review.id), hidden('revision', review.revision),
        field('Preview reference or version', 'reference'), field(`Preview deduction (${review.currency})`, 'amount'),
      ], review.observations.length ? 'Record new preview' : 'Record payroll preview', { layout: 'row-form' })}
      ${review.observations.length ? h`<details><summary>Recorded previews</summary>
        ${table(['Reference', 'Amount', 'Recorded'], review.observations.map(observation => [
          observation.reference, plainMoney(observation.amountCents, review.currency), when(observation.recordedAt, timezone),
        ]))}
      </details>` : ''}
    </section>`) : h`<p>No payroll reviews yet.</p>`}` : ''}
    ${canApprove && rules.length ? h`<section class="card"><h2>Approved rules</h2>
      ${table(['Employee', 'Deduction code', 'Effective from', 'Full-period amount'], rules.map(rule => [
        rule.name, rule.code, formatDate(rule.effectiveFrom), plainMoney(rule.amountCents, rule.currency),
      ]))}
    </section>` : ''}
  `
  return page('Benefit deductions', actor, body, { current: canReview ? '/app/payroll' : path, url })
}
