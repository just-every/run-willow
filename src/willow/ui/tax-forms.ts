import type { Bindings } from '../../auth.server'
import { employerZone, type Actor } from '../actor'
import { formatDate, formatInstant } from '../dates'
import { FILING_STATUSES, W4_DECLARATION, W4_YEAR } from '../tax-forms/form'
import { handlesW4, w4Detail, w4Forms, w4Path } from '../tax-forms/store'
import { field, form, h, hidden, page, select, table } from './html'

export async function w4FormsPage(env: Bindings, actor: Actor, url: URL) {
  const rows = await w4Forms(env, actor)
  return page('Federal W-4 forms', actor, h`<h1>Federal W-4 forms</h1>
    <section class="card">${rows.length ? table(['Employee', 'Employment start', 'Current form'], rows.map(row => [
      h`<a href="${row.href}">${row.name}</a>`, formatDate(row.startDate),
      row.version === null ? 'Ready for employee' : `Version ${row.version} · ${row.receivedAt ? 'Payroll receipt recorded' : 'Awaiting payroll receipt'}`,
    ])) : h`<p>No federal W-4 forms to show.</p>`}</section>`, { url, current: handlesW4(actor) ? '/app/payroll' : '/app' })
}

export async function w4DetailPage(env: Bindings, actor: Actor, id: string, url: URL) {
  const item = await w4Detail(env, actor, id)
  const zone = await employerZone(env)
  const latest = item.versions[0]
  return page('Federal W-4', actor, h`<p class="back"><a href="/app/tax-forms">← Federal W-4 forms</a></p>
    <h1>Federal W-4</h1><p>${item.name} · Employment starts ${formatDate(item.startDate)}</p>
    ${item.versions.length ? h`<section class="card"><h2>Signed versions</h2>${table(['Version', 'Signed', 'Payroll receipt', 'Effective date', ''], item.versions.map(version => [
      `Version ${version.version}${version.id === latest.id ? ' · Current' : ' · Replaced'}`,
      formatDate(version.signedOn),
      version.receivedAt ? formatInstant(version.receivedAt, zone) : version.id === latest.id ? 'Awaiting payroll receipt' : 'No receipt recorded',
      version.effectiveOn ? formatDate(version.effectiveOn) : '—',
      h`<a href="${version.pdf}">Download version ${version.version} PDF</a>`,
    ]))}
    ${item.canReceive && !latest.receivedAt ? h`
      <h3>Record payroll receipt for version ${latest.version}</h3>
      <p>Review the current signed PDF and enter the date its withholding instructions take effect.</p>
      ${form('w4.receive', w4Path(id), [hidden('version', latest.id), field('Effective date', 'effectiveOn', { type: 'date' })], 'Record receipt')}` : ''}
    </section>` : ''}
    ${item.blocked ? h`<p>Complete the prerequisite onboarding tasks before signing.</p>` : ''}
    ${item.canSign ? h`<section class="card"><h2>${latest ? 'Sign a replacement' : `Complete the ${W4_YEAR} form`}</h2>
      <p>${latest ? 'Enter the complete form again. Earlier signed copies and receipts stay in your history.' : 'Submit this certificate to your employer for federal income tax withholding.'} Read the <a href="https://www.irs.gov/pub/irs-pdf/fw4.pdf" rel="noreferrer">IRS instructions and worksheets</a> before signing. Complete Steps 2–4 only when they apply.</p>
      ${form('w4.sign', w4Path(id), h`
        ${hidden('case', id)}${hidden('formYear', W4_YEAR)}${hidden('previous', latest?.id ?? '')}
        <fieldset><legend>Step 1 · Personal information</legend>
          ${field('First name and middle initial', 'firstName')}${field('Last name', 'lastName')}
          ${field('Social Security number', 'ssn', { hint: 'Enter it as shown on your Social Security card.' })}
          ${field('Address', 'address')}${field('City or town, state, and ZIP code', 'cityStateZip')}
          ${select('Filing status', 'filingStatus', FILING_STATUSES, '', { blank: 'Choose a filing status' })}
          <p>Check Head of household only if you’re unmarried and pay more than half the costs of keeping up a home for yourself and a qualifying individual.</p>
        </fieldset>
        <fieldset><legend>Step 2 · Multiple jobs or spouse works</legend>
          <p>If you hold more than one job at a time, or file jointly and your spouse works, follow the IRS instructions to choose one option for this step.</p>
          <label class="check"><input type="checkbox" name="multipleJobs" value="yes"> 2(c). There are only two jobs total. Check this box on the Form W-4 for the other job as well.</label>
        </fieldset>
        <fieldset><legend>Step 3 · Claim dependents and other credits</legend>
          <p>For total income of $200,000 or less, or $400,000 or less if married filing jointly. Complete Steps 3–4(b) on the highest-paying job’s Form W-4 for the most accurate withholding.</p>
          ${field('3(a). Qualifying children under age 17 × $2,200', 'childCredits', { required: false })}
          ${field('3(b). Other dependents × $500', 'otherDependentCredits', { required: false })}
          ${field('3. Total of 3(a), 3(b), and any other credits', 'totalCredits', { required: false })}
        </fieldset>
        <fieldset><legend>Step 4 · Other adjustments</legend>
          ${field('4(a). Other income (excluding jobs)', 'otherIncome', { required: false })}
          ${field('4(b). Deductions', 'deductions', { required: false, hint: 'Use the Deductions Worksheet in the IRS instructions.' })}
          ${field('4(c). Extra withholding each pay period', 'extraWithholding', { required: false })}
          <label class="check"><input type="checkbox" name="exempt" value="yes"> I claim exemption from withholding for ${W4_YEAR} and certify that I meet both conditions in the IRS instructions. I understand I will need to submit a new Form W-4 for ${W4_YEAR + 1}.</label>
        </fieldset>
        <fieldset><legend>Step 5 · Sign here</legend>
          <label class="check"><input type="checkbox" name="declare" value="yes" required> ${W4_DECLARATION}</label>
          ${field('Type your name to sign electronically', 'signature', { hint: 'Enter your first name and middle initial, then your last name, as entered in Step 1.' })}
        </fieldset>`, latest ? 'Sign replacement W-4' : 'Sign federal W-4', { autocomplete: false })}
    </section>` : ''}`, { url, current: item.canReceive ? '/app/payroll' : '/app' })
}
