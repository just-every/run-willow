// The agent uses the same reviewed file door as the owner, against a real Worker.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { file, harness } from './harness.mjs'
import { imports } from './import-transport.mjs'
import { publishTemplate } from './publish-template.mjs'

const load = name => readFile(new URL(`fixtures/bamboohr/${name}`, import.meta.url), 'utf8')
const willowId = id => createHash('sha256').update(`willow:bamboohr:person:id:${id}`).digest('hex')
const milestone = (label, since) => console.log(`BambooHR ${label} ${((performance.now() - since) / 1000).toFixed(2)}s`)

export async function setupExportCompany(h, owner) {
  await h.api('employer.configure', owner, { name: 'Northstar Works', timezone: 'America/New_York', country: 'US', currency: 'USD' })
  await h.api('customField.define', owner, { definition: {
    key: 'handover', label: 'Handover', type: 'text', classification: 'hr', effectiveFrom: '2020-01-01',
    required: false, employeeRead: false, managerRead: false, retired: false, validation: { maxLength: 5000 },
  } })
}

export async function proveBamboohrExport(h, owner, employee) {
  const [employees, jobs, compensation] = await Promise.all(['employees.json', 'job-info.json', 'compensation.json'].map(load))
  const report = JSON.parse(employees)
  const inputs = {
    employees: file('employees.json', employees),
    jobHistory: file('job-info.json', jobs),
    compensationHistory: file('compensation.json', compensation),
    customColumn_handover: 'customHandoverNotes',
    customEffectiveFrom: '2024-11-03',
  }
  const transfer = imports(h, owner)
  const ownerPeople = () => h.api('people', owner)
  const ownerSettings = () => h.api('settings', owner)
  const [before, beforeSettings, beforeMembers] = await Promise.all([ownerPeople(), ownerSettings(), h.api('members', owner)])
  // Losing any page must block the plan and its native writes.
  const truncated = await transfer.plan({
    ...inputs, employees: file('incomplete.json', JSON.stringify({ ...report, data: report.data.slice(0, -1) })),
  }, { status: 400 })
  assert.equal(truncated.error, 'bamboohr_report_incomplete')
  assert.deepEqual(truncated.details, { expectedRows: report.data.length, suppliedRows: report.data.length - 1, currentPage: 1, totalPages: 1 })

  // This history row ID happens to be a valid employee ID. Only employeeId
  // identifies its owner in the BambooHR table response.
  const missingOwner = await transfer.plan({
    ...inputs, jobHistory: file('missing-owner.json', JSON.stringify([{
      id: '3001', date: '2024-05-02', jobTitle: 'Unattributed history',
    }])),
  }, { status: 400 })
  assert.equal(missingOwner.error, 'history_headers')
  assert.deepEqual(await ownerPeople(), before)

  const start = performance.now()
  const review = await transfer.plan(inputs)
  milestone('upload and plan', start)
  assert.deepEqual(await ownerPeople(), before)
  assert.deepEqual(review.people, { active: 140, former: 8, upcoming: 2 })
  assert.deepEqual(review.rejected.filter(row => row.kind === 'person').map(row => row.sourceId).sort(),
    ['person:id:3007:duplicate:1', 'person:id:3998', 'person:id:3999'])
  assert.ok(review.rowRejections.some(row => /duplicate of row/.test(row.reason)))
  assert.ok(review.rowRejections.some(row => /missing or unreadable hireDate/.test(row.reason)))
  assert.ok(review.rowRejections.some(row => /employee number also used/.test(row.reason)))
  const omitted = review.attention.find(item => item.sourceId === 'person:id:3003')
  assert.match(omitted.reason, /customAttachmentURL, customCutoverTime/)
  assert.ok(review.attention.some(item => item.reason.includes('has no accepted row')))
  assert.ok(review.gaps.some(item => item.includes('does not carry accounts')))

  let phase = performance.now()
  const applied = await transfer.apply(review)
  assert.equal(applied.job.state, 'completed')
  milestone('apply', phase)
  phase = performance.now()
  const receipt = await transfer.reconcile(review)
  assert.equal(receipt.ok, true)
  const [people, settings] = await Promise.all([ownerPeople(), ownerSettings()])
  assert.deepEqual(await h.api('members', owner), beforeMembers)
  const count = (kind, recordCount, carried) => {
    const rows = receipt.sourceIds.filter(item => item.kind === kind)
    assert.equal(rows.length, recordCount)
    assert.equal(rows.filter(row => row.status === 'explained' && row.reason).length, recordCount - carried)
    console.log(`BambooHR ${kind} ${recordCount} / ${carried} / ${recordCount - carried}`)
  }
  count('person', report.data.length, people.length - before.length)
  count('employment', report.data.length, people.filter(item => ['active', 'former', 'upcoming'].includes(item.status)).length -
    before.filter(item => ['active', 'former', 'upcoming'].includes(item.status)).length)
  count('department', 7, settings.departments.length - beforeSettings.departments.length)
  count('location', 3, settings.locations.length - beforeSettings.locations.length)

  // Compare the actual native versions to their source rows. A same-date job/pay
  // pair shares one terms version, so counting native versions as source rows would be wrong.
  const history = await h.api(`people/${willowId('3007')}`, owner)
  const terms = history.employment[0].terms
  const importedJobs = JSON.parse(jobs).slice(0, 3)
  const importedPay = JSON.parse(compensation).slice(0, 3)
  assert.equal(terms.length, 3)
  for (const row of importedJobs) {
    const term = terms.find(item => item.effectiveFrom === row.date)
    assert.equal(term.jobTitle, row.jobTitle)
    assert.equal(term.department.name, row.department)
    assert.equal(term.location.name, row.location)
    assert.equal(term.manager.id, willowId('3001'))
  }
  for (const [index, row] of importedPay.entries()) {
    assert.deepEqual(terms.find(item => item.effectiveFrom === row.startDate).pay, [
      { basis: 'salary', amountCents: 10345678, currency: 'EUR' },
      { basis: 'hourly', amountCents: 4235, currency: 'USD' },
      { basis: 'salary', amountCents: 9812345, currency: 'USD' },
    ][index])
  }
  for (const [kind, input, carried] of [['jobHistory', jobs, importedJobs], ['compensationHistory', compensation, importedPay]]) {
    const rows = receipt.sourceIds.filter(row => row.kind === kind)
    assert.equal(rows.length, JSON.parse(input).length)
    assert.equal(rows.filter(row => row.reason === 'Included in the dated employment versions for this person.').length, carried.length)
    assert.ok(rows.every(row => row.status === 'explained' && row.reason))
    console.log(`BambooHR ${kind} ${rows.length} / ${carried.length} / ${rows.length - carried.length}`)
  }
  milestone('reconcile', phase)
  console.log(`BambooHR transfer through reconciliation ${((performance.now() - start) / 1000).toFixed(2)}s`)

  // Five snapshots across private fields, mapped long text, currency, former
  // and future status. A regular employee sees only the permitted directory view.
  const sample = ['3001', '3003', '3013', '3141', '3149']
  for (const id of sample) {
    const row = report.data.find(item => item.eeid === id)
    const path = `people/${willowId(id)}`
    const record = await h.api(path, owner)
    const status = row.terminationDate ? 'former' : row.hireDate.startsWith('2090') ? 'upcoming' : 'active'
    const legalName = `${row.firstName} ${row.lastName}`
    const displayName = row.preferredName ? `${row.preferredName} ${row.lastName}` : legalName
    assert.deepEqual([record.name, record.legalName, record.preferredName, record.workEmail, record.employeeNumber, record.status],
      [displayName, legalName, row.preferredName, row.email, row.employeeNumber, status])
    const period = record.employment[0]
    assert.deepEqual([period.startDate, period.endDate, period.employmentType, period.terms[0].jobTitle, period.terms[0].department.name, period.terms[0].location.name, period.terms[0].manager?.id ?? null],
      [row.hireDate, row.terminationDate, row.employmentStatus === 'Part-Time' ? 'part_time' : 'full_time',
        row.jobInformationJobTitle, row.jobInformationDepartment, row.jobInformationLocation, row.jobInformationReportsTo ? willowId(row.jobInformationReportsTo) : null])
    assert.deepEqual([record.private.personal_email, record.private.phone], [row.homeEmail, row.mobilePhone])
    const handover = record.customFields.fields.find(field => field.key === 'handover')
    assert.equal(handover.value, row.customHandoverNotes ?? null)
    assert.equal(handover.history.length, row.customHandoverNotes ? 1 : 0)
    if (id === '3013') assert.deepEqual(period.terms[0].pay, { basis: 'salary', amountCents: 9243127, currency: 'EUR' })
    const ownerPage = await h.raw(`/app/${path}`, { cookie: owner })
    assert.equal(ownerPage.status, 200)
    assert.ok((await ownerPage.text()).includes(displayName))

    if (status === 'former') {
      await h.api(path, employee, undefined, 404)
      assert.equal((await h.raw(`/app/${path}`, { cookie: employee })).status, 404)
      continue
    }
    const visible = await h.api(path, employee)
    assert.deepEqual([visible.name, visible.workEmail, visible.status], [displayName, row.email, status])
    assert.equal(visible.private, undefined)
    assert.equal(visible.employment, undefined)
    assert.deepEqual(visible.customFields.fields, [])
    const employeePage = await h.raw(`/app/${path}`, { cookie: employee })
    assert.equal(employeePage.status, 200)
    const html = await employeePage.text()
    assert.ok(html.includes(displayName))
    for (const privateValue of [row.homeEmail, row.mobilePhone, row.customAttachmentURL, '92,431.27'].filter(Boolean)) {
      assert.ok(!html.includes(privateValue))
    }
  }
  assert.equal((await h.raw(`/api/willow/people/${willowId(sample[0])}`)).status, 401)
  console.log(`BambooHR five owner and employee profile checks ${sample.join(', ')}`)

  phase = performance.now()
  const repeat = await transfer.plan(inputs)
  assert.equal(repeat.planId, review.planId)
  assert.equal((await transfer.apply(repeat)).job.id, applied.job.id)
  assert.deepEqual(await transfer.reconcile(repeat), receipt)
  assert.deepEqual(await ownerPeople(), people)
  assert.deepEqual(await ownerSettings(), settings)
  assert.deepEqual(await h.api(`people/${willowId('3007')}`, owner), history)
  assert.deepEqual(await h.api('members', owner), beforeMembers)
  milestone('idempotent replay', phase)
}

export async function runBamboohrExportProof() {
  const emails = []
  const h = await harness({ async provider(request) {
    assert.equal(new URL(request.url).hostname, 'api.sendgrid.com')
    const message = await request.json()
    emails.push(...message.personalizations.flatMap(item => item.to.map(recipient => recipient.email)))
    return new Response(null, { status: 202 })
  } })
  try {
    assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Northstar Works Owner' } })).status, 303)
    const owner = await h.signIn(h.vars.OWNER_EMAIL)
    assert.equal((await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
    await setupExportCompany(h, owner)
    const template = await publishTemplate(h, owner, { kind: 'joiner', name: 'Northstar', requiredFields: [],
      taskTitle: ['First day'], taskAssignee: ['employee'], taskDueDays: ['0'] })
    const contact = 'existing-employee@example.com'
    const employee = await h.api('joiner.start', owner, { template: template.id, legalName: 'Existing Employee', workEmail: contact,
      startDate: '2020-01-01', jobTitle: 'Administrator', employmentType: 'full_time' })
    await h.api('access.give', owner, { person: employee.person })
    const reader = await h.signIn(contact, { requested: true })
    const mailBefore = emails.length
    await proveBamboohrExport(h, owner, reader)
    assert.equal(emails.length, mailBefore, 'move-in and replay used no mail transport')
  } finally {
    await h.close()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await runBamboohrExportProof()
