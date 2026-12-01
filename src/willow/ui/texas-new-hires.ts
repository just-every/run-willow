import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { insist } from '../core'
import { formatDate } from '../dates'
import { legalEntities } from '../employer'
import { TEXAS_NEW_HIRES_PATH, TEXAS_REPORTING_GUIDE, texasNewHire, texasNewHires } from '../texas-new-hires'
import { field, form, h, hidden, page, select, table, tag, when } from './html'

const title = 'Texas new-hire reporting'
const officialForm = 'https://www.texasattorneygeneral.gov/sites/default/files/files/child-support/forms/Tx_employer_new_hire_rpt_0523.pdf'
const localField = { autocomplete: 'off', required: false }

export async function texasNewHiresPage(env: Bindings, actor: Actor, url: URL) {
  const reports = await texasNewHires(env, actor)
  return page(title, actor, h`
    <header class="page-head"><h1>${title}</h1></header>
    <section class="card">${reports.length ? table(['Worker', 'Legal entity', 'Start date', 'Filing due', 'Status'], reports.map(report => [
      h`<a href="${TEXAS_NEW_HIRES_PATH}/${report.id}">${report.employeeName}</a>`,
      report.legalEntity?.name ?? 'Assign a legal entity', formatDate(report.startDate), formatDate(report.dueDate), tag(report.status),
    ])) : h`<p>Texas joiners appear here when their starting location has a Texas work state.</p>`}</section>
  `, { current: TEXAS_NEW_HIRES_PATH, url })
}

export async function texasNewHirePage(env: Bindings, actor: Actor, id: string, url: URL) {
  const report = await texasNewHire(env, actor, id)
  const path = `${TEXAS_NEW_HIRES_PATH}/${id}`
  const reviewedRevision = url.searchParams.get('review')
  if (reviewedRevision !== null && reviewedRevision !== report.revision) {
    return page('Texas new-hire report changed', actor, h`
      <h1>Texas new-hire report changed</h1>
      <p>Review the current report and check which details you filed before recording a receipt.</p>
      <p><a href="${path}">Open the current report</a></p>
    `, { current: TEXAS_NEW_HIRES_PATH, status: 409 })
  }
  if (url.searchParams.get('print') === '1') {
    insist(report.legalEntity, 'entity_required', 409)
    const returnTo = report.revision ? `${path}?review=${encodeURIComponent(report.revision)}` : path
    return page('Texas new-hire report', actor, h`
      <article class="texas-hire-print">
        <p class="back"><a href="${returnTo}">Back to report</a></p>
        <h1>Texas new-hire report</h1>
        <p class="print-instructions">Complete the blank fields, then use your browser’s Print command. Entries stay on this page. Use the <a href="${TEXAS_REPORTING_GUIDE}">Texas reporting instructions</a> to file online or use the <a href="${officialForm}">official paper form</a>.</p>
        <section><h2>Employer</h2>
          <p><strong>Legal entity</strong> ${report.legalEntity.name}</p>
          ${field('Federal employer identification number (FEIN)', 'fein', localField)}
          ${field('Mailing address for income withholding orders, including city, state and ZIP', 'employerAddress', localField)}
        </section>
        <section><h2>Employee</h2>
          <p><strong>Legal name</strong> ${report.employeeName}</p>
          <p><strong>First day of paid work</strong> ${formatDate(report.startDate)}</p>
          ${field('Social Security number (SSN)', 'ssn', localField)}
          ${field('Home address, including city, state and ZIP', 'employeeAddress', localField)}
        </section>
        <p><strong>Filing due</strong> ${formatDate(report.dueDate)}</p>
      </article>
    `, { showNav: false })
  }
  const entities = report.legalEntity ? [] : await legalEntities(env)
  return page('Texas new-hire report', actor, h`
    <p class="back"><a href="${TEXAS_NEW_HIRES_PATH}">Back to Texas new-hire reporting</a></p>
    <header class="page-head"><h1>Texas new-hire report</h1></header>
    <section class="card">
      <dl class="facts">
        <dt>Worker</dt><dd><a href="/app/people/${report.personId}">${report.employeeName}</a></dd>
        <dt>Legal entity</dt><dd>${report.legalEntity?.name ?? 'Unassigned'}</dd>
        <dt>Start date</dt><dd>${formatDate(report.startDate)}</dd>
        <dt>Filing due</dt><dd>${formatDate(report.dueDate)}</dd>
        <dt>Status</dt><dd>${tag(report.status)}</dd>
      </dl>
      ${report.legalEntity ? h`<p><a href="${path}?print=1">Open printable report</a></p>`
        : entities.length ? form('period.entity', TEXAS_NEW_HIRES_PATH, [
          hidden('period', id), select('Legal entity for this employment period', 'entity',
            entities.map(entity => ({ value: entity.id, label: entity.name })), '', { blank: 'Choose a legal entity' }),
        ], 'Assign legal entity') : h`<p><a href="/app/settings">Add a legal entity in Settings</a> before preparing this report.</p>`}
    </section>
    <section class="card"><h2>Filing receipt</h2>
      ${report.receipt ? h`<dl class="facts"><dt>Reference</dt><dd>${report.receipt.reference}</dd><dt>Recorded</dt><dd>${when(report.receipt.recordedAt, 'America/Chicago')}</dd></dl>`
        : report.legalEntity ? h`<p>File with the <a href="${TEXAS_REPORTING_GUIDE}">Texas Office of the Attorney General</a>, then record the receipt here.</p>
          ${form('texasNewHire.receipt', path, [
            hidden('period', id), hidden('revision', report.revision),
            field('Filing receipt reference', 'receipt', { hint: 'Enter the confirmation or tracking reference from your filing.' }),
          ], 'Record filing receipt')}`
        : h`<p>Assign the legal entity for this employment period to record a receipt.</p>`}
    </section>
  `, { current: TEXAS_NEW_HIRES_PATH, url })
}
