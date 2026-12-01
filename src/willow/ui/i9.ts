import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { employer } from '../employer'
import { i9Representatives, readI9 } from '../preboarding/i9'
import { I9_ATTESTATIONS, I9_AUTH_FIELDS, I9_CITIZENSHIP, I9_DOCUMENT_FIELDS, I9_DOCUMENT_SLOTS, I9_EDITION, I9_EMPLOYEE_FIELDS, I9_EVERIFY_STATUSES, I9_REP_FIELDS } from '../preboarding/i9-fields'
import { area, field, form, h, hidden, page, raw, select, table } from './html'

export async function i9JoinerInputs(env: Bindings, actor: Actor, person?: string) {
  if (!actor.owner || (await employer(env))?.country !== 'US') return []
  return [
    select('I-9 authorized representative', 'i9Representative', await i9Representatives(env, person), '',
      { required: false, blank: 'Do not add I-9 tasks' }),
    field('I-9 Section 2 due date', 'i9Section2Due', { type: 'date', required: false,
      hint: 'Optional with a representative. Willow defaults to the third weekday after the start date. Adjust for your applicable deadline.' }),
  ]
}

export async function i9AssignmentPanel(env: Bindings, id: string, person: string, representative: string) {
  const members = await i9Representatives(env, person)
  const current = members.find(member => member.value === representative)
  const replacements = members.filter(member => member.value !== representative)
  return h`<section class="card"><h2>Form I-9 assignment</h2>
    <p>Authorized representative: ${current?.label ?? 'Current assignee no longer has access'}</p>
    ${replacements.length ? form('i9.assign', `/app/cases/${id}`, [
      hidden('case', id), hidden('previous', representative), select('Replacement representative', 'representative', replacements, '', { blank: 'Choose a representative' }),
    ], 'Reassign Section 2', { secondary: true }) : ''}</section>`
}

const documentPath = [{ value: 'a', label: 'List A' }, { value: 'bc', label: 'List B and List C' }]
const labelFor = (options: { value: string; label: string }[], value: string) => options.find(option => option.value === value)?.label ?? value

function attest(section: 1 | 2, previous: number) {
  return [
    ...(previous ? [area('Reason for correction', 'correctionReason')] : []),
    field('Type your full name to sign', 'signedName'),
    h`<p>${I9_ATTESTATIONS[section]}</p><label class="check"><input type="checkbox" name="attest" value="yes" required> I attest and agree to sign electronically</label>`,
  ]
}

function employeeForm(id: string, path: string, version: number, fields: Record<string, string> = {}) {
  return form('i9.section1', path, [
    hidden('case', id), hidden('version', version),
    ...I9_EMPLOYEE_FIELDS.map(([key, label, type, optional]) => field(label, key, {
      type, value: fields[key], required: !optional,
      hint: key === 'ssn' ? 'Generally optional for Form I-9. Required if your employer participates in E-Verify.' : '',
    })),
    select('Citizenship or immigration status', 'citizenship', I9_CITIZENSHIP, fields.citizenship, { blank: 'Choose your status' }),
    h`<p>Enter the USCIS A-number for a lawful permanent resident. If you select authorized to work, enter one identifier and your expiration date or check that your authorization has no expiration.</p>`,
    ...I9_AUTH_FIELDS.map(([key, label]) => field(label, key, { type: key === 'authorizedUntil' ? 'date' : 'text', value: fields[key], required: false })),
    h`<label class="check"><input type="checkbox" name="noExpiration" value="yes"${fields.noExpiration ? raw(' checked') : ''}> My work authorization has no expiration date</label>`,
    ...attest(1, version),
  ], version ? 'Sign corrected Section 1' : 'Sign Section 1')
}

function representativeForm(id: string, path: string, version: number, first: number, fields: Record<string, string> = {}) {
  return form('i9.section2', path, [
    hidden('case', id), hidden('version', version), hidden('sectionOneVersion', first),
    select('Documents examined', 'documentPath', documentPath, fields.documentPath, { blank: 'Choose the applicable lists' }),
    ...I9_DOCUMENT_SLOTS.map(([slot, title]) => h`<fieldset><legend>${title}</legend>
      ${I9_DOCUMENT_FIELDS.map(([key, label]) => field(label, slot + key, { type: key === 'Expires' ? 'date' : 'text', required: false, value: fields[slot + key] }))}
    </fieldset>`),
    ...I9_REP_FIELDS.map(([key, label]) => field(label, key, { value: fields[key] })),
    area('Additional information', 'additionalInformation', fields.additionalInformation, false),
    h`<label class="check"><input type="checkbox" name="alternativeProcedure" value="yes"${fields.alternativeProcedure ? raw(' checked') : ''}> I used an alternative procedure authorized by DHS</label>`,
    ...attest(2, version),
  ], version ? 'Sign corrected Section 2' : 'Sign Section 2')
}

type Revision = Awaited<ReturnType<typeof readI9>>['revisions'][number]
function signedRecord(revision: Revision, path: string, superseded: boolean) {
  const { section, version, sectionOneVersion, fields } = revision
  const values: [string, string][] = section === 1 ? [
    ...I9_EMPLOYEE_FIELDS.map(([key, label]): [string, string] => [label, fields[key]]),
    ['Citizenship or immigration status', labelFor(I9_CITIZENSHIP, fields.citizenship)],
    ...I9_AUTH_FIELDS.map(([key, label]): [string, string] => [label, fields[key]]),
    ['No work authorization expiration', fields.noExpiration],
  ] : [
    ['First day of employment', fields.startDate], ['Documents examined', labelFor(documentPath, fields.documentPath)],
    ...I9_DOCUMENT_SLOTS.flatMap(([slot, title]) => I9_DOCUMENT_FIELDS.map(([key, label]): [string, string] => [`${title}: ${label}`, fields[slot + key]])),
    ...I9_REP_FIELDS.map(([key, label]): [string, string] => [label, fields[key]]),
    ['Additional information', fields.additionalInformation], ['DHS-authorized alternative procedure', fields.alternativeProcedure || 'No'],
  ]
  return h`<section class="card"><h2>Section ${section}, signed revision ${version}</h2>
    <p>Form edition ${revision.edition} · Signed by ${revision.signedName} on ${revision.signedOn}</p>
    ${superseded ? h`<p>Superseded revision</p>` : ''}
    ${sectionOneVersion ? h`<p>Based on <a href="${path}?section=1&amp;version=${sectionOneVersion}">Section 1 revision ${sectionOneVersion}</a>.</p>` : ''}
    <p>${revision.attestation}</p><dl class="facts">${[...values, ['Reason for correction', fields.correctionReason]].filter(([, value]) => value).map(([label, value]) => h`<dt>${label}</dt><dd>${value}</dd>`)}</dl>
  </section>`
}

export async function i9Page(env: Bindings, actor: Actor, id: string, url: URL) {
  const record = await readI9(env, actor, id, url.searchParams)
  const path = `/app/preboarding/i9/${id}`
  const employee = record.revisions.find(revision => revision.section === 1)
  const representative = record.revisions.find(revision => revision.section === 2)
  return page('Form I-9', actor, h`
    <p class="back"><a href="${record.historical ? path : `/app/cases/${id}`}">${record.historical ? '← Current I-9 record' : '← Joiner case'}</a></p>
    <h1>Form I-9</h1><p>${record.name} · First day of employment ${record.startDate}</p>
    ${record.revisions.map(revision => signedRecord(revision, path, revision.section === 1
      ? revision.version !== record.first
      : revision.version !== record.second || revision.sectionOneVersion !== record.first))}
    ${record.historical ? '' : h`
      <p>Form edition ${I9_EDITION}. Consult the <a href="https://www.uscis.gov/i-9">USCIS instructions and lists of acceptable documents</a>.</p>
      ${representative && representative.sectionOneVersion !== record.first ? h`<p>Section 1 was corrected. Section 2 needs a new signature for the current revision.</p>` : ''}
      ${record.employee ? h`<section class="card"><details ${!record.first ? 'open' : ''}><summary>${record.first ? 'Correct employee Section 1' : 'Complete employee Section 1'}</summary>
        ${employeeForm(id, path, record.first, employee?.fields)}</details></section>` : ''}
      ${record.representative ? h`<section class="card"><h2>Authorized representative Section 2</h2>
        ${record.first ? h`<details ${representative?.sectionOneVersion !== record.first ? 'open' : ''}><summary>${record.second ? 'Correct and sign Section 2' : 'Examine documents and sign Section 2'}</summary>
          <p>Review Section 1 revision ${record.first}. Examine the documents the employee chooses to present.</p>
          ${representativeForm(id, path, record.second, record.first, representative?.fields)}</details>` : h`<p>Waiting for the employee to sign Section 1.</p>`}</section>` : ''}
      ${record.versions.length ? h`<section class="card"><h2>Signed revision history</h2><ul>
        ${record.versions.map(revision => h`<li><a href="${path}?section=${revision.section}&amp;version=${revision.version}">Section ${revision.section} revision ${revision.version}</a> · ${revision.signed_on}</li>`)}
      </ul></section>` : ''}
      ${record.eVerify ? h`<section class="card"><h2>E-Verify</h2><p>Record updates from your external E-Verify case. These entries do not change the I-9 or employment status.</p>
        ${record.eVerify.length ? table(['Status', 'Case reference', 'Recorded'], record.eVerify.map(event => [labelFor(I9_EVERIFY_STATUSES, event.status), event.reference, new Date(event.recordedAt).toISOString().slice(0, 10)])) : h`<p>No external case recorded.</p>`}
        ${record.eVerify.length || representative?.sectionOneVersion === record.first ? form('i9.everify', path, [hidden('case', id), hidden('version', record.eVerify[0]?.version ?? 0), field('External case reference', 'reference', { value: record.eVerify[0]?.reference }),
          select('External status', 'status', I9_EVERIFY_STATUSES, '', { blank: 'Choose a status' })], 'Record external update') : h`<p>Both I-9 sections must be signed before the first external update.</p>`}</section>` : ''}
    `}`, { current: '/app/people', url })
}
