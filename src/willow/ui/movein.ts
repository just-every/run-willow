import { prepareSource } from '../movein/prepare'
import { describeImportBlocker } from './errors'
import { effectiveFieldDefinitions } from '../custom-fields/store'
import { insist } from '../core'
import { doorCall, uploadAndPlan } from '../movein/door'
import { doorSettings } from '../movein/authority'
// Move-in page: dry-run preview of an employee export, apply bound to the
// reviewed fingerprint, and the import journal with undo.
import type { Bindings } from '../../auth.server'
import { requireOwner, type Actor } from '../actor'
import { formatDate, formatInstant } from '../dates'
import { employer, settings } from '../employer'
import type { Input } from '../input'
import { policies } from '../leave'
import { formatPay } from '../money'
import { importJobs, type Preview } from '../movein/bamboohr'
import { IMPORT_SOURCES, isImportSource } from '../movein/sources'
import { fileField, field, form, h, hidden, page, select, table, tag, type Html } from './html'

const IMPORT_RECORDS: Record<string, string> = { person: 'Person', period: 'Employment', terms: 'Employment terms', pay: 'Pay', account: 'Leave account', department: 'Department', location: 'Location', document: 'Document', fieldValue: 'Custom field value', recordRow: 'Record table entry', erasure: 'Erased import source' }

const DATE_FORMATS = [{ value: 'YMD', label: 'Year-month-day (2025-12-31)' }, { value: 'DMY', label: 'Day/month/year (31/12/2025)' }, { value: 'MDY', label: 'Month/day/year (12/31/2025)' }]

export async function importPage(env: Bindings, actor: Actor, url: URL) {
  requireOwner(actor)
  const [jobs, data, company, business, custom] = await Promise.all([importJobs(env, actor), settings(env), employer(env), doorSettings(env, actor),effectiveFieldDefinitions(env,actor.today)])
  const body = h`<h1>Move in</h1><p>Bring your people and employment records across from BambooHR, Rippling or HiBob. Uploads stay private and you review the proposed changes before applying them.</p>
<section class="card"><h2>1. Preview</h2><form method="post" action="/app/import/preview" enctype="multipart/form-data">
${select('Source', 'source', Object.entries(IMPORT_SOURCES).map(([value, source]) => ({ value, label: source.label })), 'bamboohr')}
${fileField('Employee report (BambooHR CSV, XLSX or saved-report JSON, Rippling or HiBob CSV)', 'employees', { required: true, accept: '.csv,.xlsx,.json' })}
<p>For Rippling, add Employee, Start Date and Title to an employee grid report, then download it as CSV with Employee ID included and ISO dates. Add End Date for former employees and Manager – Work Email for reporting lines. <a href="https://developer.rippling.com/documentation/rippling-platform/reports/sharing#download-a-report">Rippling download options</a></p>
<p>For HiBob, download a General report CSV with Employee ID, First name, Surname, Start date and Job title. Include Termination date for former workers and Manager’s ID for reporting lines. <a href="https://apidocs.hibob.com/docs/explore-reports">HiBob report formats</a></p>
<fieldset><legend>Optional BambooHR files</legend>
${fileField('Job history (BambooHR JSON or .csv with employeeId or employeeNumber, date, jobTitle, department, location and reportsTo) — optional', 'jobHistory', { accept: '.csv,.json' })}
${fileField('Compensation history (BambooHR JSON or .csv with employeeId or employeeNumber, startDate, rate, type, paidPer and currency) — optional', 'compensationHistory', { accept: '.csv,.json' })}
${fileField('Time-off balances (.csv: id, timeOffType, balance, units, asOf)', 'balances', { accept: '.csv' })}
${fileField('Documents (.zip with manifest.csv: file, id, category, title)', 'documents', { accept: '.zip' })}
${fileField('Record tables (.zip with tables/<table>.csv, or one <table>.csv)', 'tables', { accept: '.zip,.csv' })}
</fieldset>
${select('Dates in these files', 'dateFormat', DATE_FORMATS, 'YMD')}
${select('Working schedule for imported employment', 'schedule', data.schedules.map(row => ({ value: row.id, label: row.name })), '', { required: false, blank: 'None (set later)' })}
${custom.length?h`<details><summary>Custom field columns</summary><p>Column names default to custom:&lt;key&gt;. Values use the field definition on the effective date. To import into a retired field, choose a date when it was active. Missing required values and invalid values reject that person.</p>${field('Custom values effective date','customEffectiveFrom',{value:actor.today,type:'date',required:true})}${custom.map(d=>field(`${d.label} (${d.type}${d.retired?', retired':d.required?', required':''})`,`customColumn_${d.key}`,{value:`custom:${d.key}`}))}</details>`:''}
<label><input type="checkbox" name="catchup" value="yes"> Compare with the previous import (catch-up)</label><button type="submit">Preview import</button></form></section>
<section class="card"><h2>Imports</h2><p class="muted">Source records count people, employment, history rows, departments, locations, balances, documents and table rows separately, including records that need no native write.</p>${jobs.length ? table(['Applied', 'Source', 'State', 'Source records processed', '', 'Approval'], jobs.map(job => [formatInstant(job.appliedAt, company?.timezone ?? 'UTC'), isImportSource(job.source) ? IMPORT_SOURCES[job.source].label : job.source, tag(job.state), job.effects,
    job.state === 'completed' ? (job.blockers.length ? h`<p>Undo is blocked by later work:</p><ul>${job.blockers.map(blocker => h`<li>${blocker.href ? h`<a href="${blocker.href}">${blocker.label}</a>` : blocker.label ?? IMPORT_RECORDS[blocker.kind] ?? 'Imported record'}: ${describeImportBlocker(blocker.reason)}</li>`)}</ul>` : h`${job.planId ? importForm([hidden('action','reconcile'),hidden('planId',job.planId),hidden('source',job.source)],'Reconcile',{secondary:true}) : ''}${importForm([hidden('job', job.id), hidden('action', job.planId ? 'undo' : 'legacy-undo'), hidden('planId', job.planId ?? ''),hidden('source',job.source)], 'Undo this import', { secondary: true })}`)
      : ['undoing', 'applying','queued','failed','rolling_back'].includes(job.state) ? job.planId ? importForm([hidden('planId', job.planId ?? ''),hidden('source',job.source), hidden('fingerprint', job.fingerprint ?? ''), hidden('action', job.state === 'undoing' ? 'undo' : 'apply')], 'Resume', { secondary: true }) : importForm([hidden('job',job.id),hidden('action','legacy-undo')],'Undo interrupted legacy import',{secondary:true}) : '', h`${job.state==='completed'&&job.planId?form('import.access','/app/import',[hidden('job',job.id),select('Portal invitations','choice',[{value:'defer',label:'Defer invitations'},{value:'invite',label:'Invite current employees'}],'defer'),field('Invitation reason','reason')],'Save invitation choice',{secondary:true}):''}${job.caption ? h`<details><summary>Approval</summary><pre>${job.caption.replace(/, fingerprint [a-f0-9]{64}$/, "")}</pre></details>` : ''}`]))
    : h`<p class="muted">No imports yet.</p>`}</section>
<section class="card"><h2>Business imports</h2><p>Business is ${business.enabled?'enabled':'disabled'}. Your own imports always use the reviewed plan above. Revoked keys: ${business.revokedKids.join(', ')||'none'}.</p>${form('import.settings','/app/import',[hidden('enabled',business.enabled?'no':'yes')],business.enabled?'Disable Business imports':'Enable Business imports',{secondary:true})}</section>`
  return page('Move in', actor, body, { current: '/app/import', url })
}

export async function previewPage(env: Bindings, actor: Actor, input: Input, url: URL, request: Request) {
  requireOwner(actor)
  const source = input.text('source', { optional: true }) || 'bamboohr'
  insist(isImportSource(source), 'unknown_import_source')
  if(input.has('previousPlanId')) {
    const planId=input.text('previousPlanId',{max:100})
    const prior=await doorCall(env,request,source,'status',{planId})
    insist(!prior.job,'preview_already_applied',409)
    await doorCall(env,request,source,'undo',{planId})
  }
  const prepared = await prepareSource(env, input, source)
  const plan = await uploadAndPlan(env,request,source,{...prepared.preview.carry,...(input.flag('catchup')?{catchup:'yes'}:{})})
  const preview: Preview = { ...plan, rejected: plan.rowRejections, carry: prepared.preview.carry }

  const policyList = await policies(env)
  const carried = (except: string[] = []): Html[] => Object.entries(preview.carry).filter(([name]) => !except.some(prefix => name.startsWith(prefix))).map(([name, value]) => hidden(name, value))
  const unmappedTypes = [...new Set(preview.rejected.map(item => item.reason.match(/no Willow leave policy for "([^"]+)"/)?.[1]).filter(Boolean) as string[])]
  const counts = preview.counts as Record<string, unknown>
  const body = h`<p class="back"><a href="/app/import">← Move in</a></p><h1>Import preview</h1><p>Uploads and this plan are retained privately. No people or employment records have changed.</p>
<div class="grid"><section class="card"><h2>Summary</h2><ul><li>${preview.people.active} active, ${preview.people.upcoming} upcoming and ${preview.people.former} former employment periods</li><li>${counts.effects} native records to write from ${counts.unique} source records; ${counts.rejected} source records rejected; ${counts.duplicates} repeated records collapsed</li>${preview.create.departments.length ? h`<li>New departments: ${preview.create.departments.join(', ')}</li>` : ''}${preview.create.locations.length ? h`<li>New locations: ${preview.create.locations.join(', ')}</li>` : ''}</ul><p class="muted">Each person and employment period counts separately. Departments and locations already in Willow are processed without a write. History shows the source records processed.</p></section>
<section class="card"><h2>Balances to sign off</h2>${preview.balances.length ? table(['Person', 'Type', 'Hours', 'As of'], preview.balances.map(item => [item.person, `${item.type} → ${item.policy}`, item.hours, formatDate(item.asOf)])) : h`<p class="muted">None.</p>`}</section>
<section class="card"><h2>Documents</h2>${preview.documents.length ? h`<ul>${preview.documents.map(item => h`<li>${item.person}: ${item.title} (${item.category})</li>`)}</ul>` : h`<p class="muted">None.</p>`}</section>
<section class="card"><h2>Job and compensation history</h2>${preview.history.length ? h`<p>${preview.history.length} dated source rows. Changes for the same person on the same date share one employment version.</p>${table(['Person', 'Effective date', 'Type', 'Change'], preview.history.map(item => [item.person, formatDate(item.date), item.kind, item.pay ? formatPay(item.pay.basis, item.pay.amountCents, item.pay.currency) : item.jobTitle ?? '']))}` : h`<p class="muted">None.</p>`}</section>
<section class="card"><h2>Record tables</h2>${preview.tables?.length ? h`<ul>${preview.tables.map(item => h`<li>${item.person}: ${item.rows} ${item.table} row(s)</li>`)}</ul>` : h`<p class="muted">None.</p>`}</section></div>
${preview.rejected.length ? h`<section class="card"><h2>Rejected rows</h2><ul>${preview.rejected.map(item => h`<li>${item.location}: ${item.reason}</li>`)}</ul></section>` : ''}
${preview.attention.length ? h`<section class="card"><h2>Needs attention</h2><ul>${preview.attention.map(item => h`<li>${item.location}: ${item.reason}</li>`)}</ul></section>` : ''}
${preview.unknowns.length ? h`<section class="card"><h2>Unknown after import</h2><p class="muted">Imported as explicitly unknown; fill them in Willow.</p><ul>${preview.unknowns.map(item => h`<li>${item.person}: ${item.missing.join(', ')}</li>`)}</ul></section>` : ''}
<section class="card"><h2>Gaps</h2><ul>${preview.gaps.map(gap => h`<li>${gap}</li>`)}</ul></section>
${unmappedTypes.length ? h`<section class="card"><h2>Time-off types</h2><form method="post" action="/app/import/preview">${carried(['map_'])}${hidden('previousPlanId',plan.planId)}${hidden('source',source)}${input.flag('catchup')?hidden('catchup','yes'):''}${unmappedTypes.map(type => select(`BambooHR “${type}”`, `map_${type.toLowerCase().replace(/[^a-z0-9]/g, '')}`, policyList.map(policy => ({ value: policy.id, label: policy.name })), '', { required: false, blank: 'Not mapped' }))}<button type="submit" class="secondary">Preview again with this mapping</button></form></section>` : ''}
<section class="card"><h2>2. Apply</h2><p>Review: ${IMPORT_SOURCES[source].label} · ${preview.carry.employees_name} · ${preview.people.active + preview.people.upcoming + preview.people.former} employment period(s) · ${counts.effects} native records to write.</p><p>Applies exactly this preview. If anything changed since, you will be asked to preview again.</p>${importForm( [hidden('planId',plan.planId), hidden('source',source), hidden('fingerprint', preview.fingerprint), hidden('action','apply')], 'Apply import')}</section>`
  return page('Import preview', actor, body, { current: '/app/import', url })
}

function importForm(fields: Html[], label: string, options: {secondary?:boolean} = {}) {
  return h`<form method="post" action="/app/import/execute">${fields}<button type="submit" class="${options.secondary?'secondary':''}">${label}</button></form>`
}
