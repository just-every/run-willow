// MIGRATE-001: a downloaded Bob General report through the native move-in doors.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { file, harness } from './harness.mjs'
import { imports } from './import-transport.mjs'

const filename = 'hibob-general-report.csv'
const report = await readFile(new URL(`./fixtures/${filename}`, import.meta.url))
const csv = report.toString().replaceAll('\n', '\r\n')
const effectiveFrom = '2024-10-01'
const customOptions = { customEffectiveFrom: effectiveFrom, customColumn_cost_center: 'Cost center' }
const bundle = { employees: file(filename, '\uFEFF' + csv, 'text/csv'), dateFormat: 'DMY', ...customOptions }
const formFor = fields => {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.set(name, value)
  return form
}

async function start(h, name) {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Olive Owner' } })).status, 303)
  const cookie = await h.signIn(h.vars.OWNER_EMAIL)
  assert.equal((await h.raw('/setup', { cookie, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
  await h.api('employer.configure', cookie, { name, timezone: 'America/Toronto', country: 'CA', currency: 'CAD' })
  return cookie
}

const h = await harness()
try {
  const owner = await start(h, 'Juniper Works')
  const api = (path, body, status) => h.api(path, owner, body, status)
  const transfer = imports(h, owner, 'hibob')
  const moveIn = await h.raw('/app/import', { cookie: owner })
  assert.equal(moveIn.status, 200)
  assert.match(await moveIn.text(), /<option value="hibob">HiBob<\/option>/)
  const department = (await api('department.create', { name: 'Engineering' })).id
  const definition = {
    key: 'cost_center', label: 'Cost center', classification: 'hr', type: 'number', effectiveFrom: '2024-01-01',
    validation: { min: '0', max: '999' }, required: true, employeeRead: false, managerRead: false, retired: false,
  }
  const field = await api('customField.define', { definition })
  const oldField = await api('customField.define', { definition: {
    key: 'office_zone', label: 'Office zone', classification: 'general', type: 'text', effectiveFrom: '2024-01-01',
    validation: { maxLength: 12 }, required: false, employeeRead: true, managerRead: false, retired: false,
  } })
  await api('customField.define', { definition: {
    key: 'office_zone', id: oldField.id, label: 'Office zone', classification: 'general', type: 'text', effectiveFrom,
    validation: { maxLength: 12 }, required: false, employeeRead: true, managerRead: false, retired: true,
  } })
  assert.match(await (await h.raw('/app/import', { cookie: owner })).text(), /name="customColumn_office_zone"/, 'the owner can map a retired field on a historical date')
  const badHeaders = await transfer.plan({ employees: file('wrong.csv', 'Employee ID,First name,Surname\n1,Jane,Smith\n') }, { status: 400 })
  assert.equal(badHeaders.error, 'hibob_headers')
  const heading = 'Employee ID,First name,Surname,Start date,Job title'
  const empty = await transfer.plan({ employees: file('empty.csv', heading + '\n') }, { status: 400 })
  assert.equal(empty.error, 'hibob_no_workers')
  const credentialUpload = await transfer.upload({
    employees: file('credentials.csv', `${heading},Password\n1,Jane,Smith,2024-09-16,Coordinator,${randomUUID()}\n`),
  })
  const screened = await transfer.request('plan', { uploadId: credentialUpload }, 422)
  assert.equal(screened.error, 'source_credential')
  await transfer.request('uploads', { uploadId: credentialUpload }, 404)
  const uploadId = await transfer.upload(bundle)
  await imports(h, owner).request('plan', { uploadId }, 404)
  const form = formFor({ source: 'hibob', dateFormat: 'DMY', ...customOptions })
  form.set('employees', new Blob(['\uFEFF' + csv], { type: 'text/csv' }), filename)
  const review = await h.raw('/app/import/preview', { cookie: owner, form })
  const page = await review.text()
  assert.equal(review.status, 200, page.slice(0, 250))
  for (const msg of [
    '8 active, 1 upcoming and 1 former employment periods',
    'row 16: duplicate Employee ID from row 5', 'unreadable Start date', 'former worker without a Termination date',
    'missing Employee ID', 'field_value_out_of_bounds', 'required_field_value',
    'work email already used', 'unreadable work email', 'manager is absent, rejected or ambiguous', 'unreadable Date of birth',
    'Columns without a Willow mapping: Office zone',
    'Conflicting values in Work email', 'Employment contract could not be carried across',
  ]) assert.ok(page.includes(msg), msg)
  assert.ok(!page.includes('Unmapped team'), 'rejected workers contribute no departments')
  assert.deepEqual(await api('people'), [], 'review changes no people')
  const htmlInput = name => page.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1]
  const planId = htmlInput('planId'), fingerprint = htmlInput('fingerprint')
  assert.ok(planId && fingerprint)
  await transfer.request('apply', { planId, reviewedFingerprint: '0'.repeat(64) }, 403)
  const applied = await h.raw('/app/import/execute', { cookie: owner, form: formFor({ source: 'hibob', action: 'apply', planId, fingerprint }) })
  assert.equal(applied.status, 303, (await applied.text()).slice(0, 250))
  assert.equal((await transfer.reconcile({ planId })).ok, true)
  const history = await api('imports')
  assert.equal(history.find(job => job.planId === planId)?.source, 'hibob')
  const people = await api('people')
  assert.equal(people.length, 10)
  const find = email => people.find(row => row.workEmail === email).id
  const anaId = find('ana.lopez@juniper.example'), minaId = find('mina.okafor@juniper.example')
  const ana = await api(`people/${anaId}`)
  assert.equal(ana.legalName, 'Anaïs López')
  assert.equal(ana.preferredName, 'Ana')
  assert.equal(ana.employeeNumber, '000041')
  assert.equal(ana.private.personal_email, 'ana.l@example.net')
  assert.equal(ana.private.phone, '+1 514 555 0101')
  assert.equal(ana.private.date_of_birth, '1992-02-29')
  const [period] = ana.employment
  assert.equal(period.startDate, '2024-09-16')
  assert.equal(period.employmentType, 'full_time')
  assert.equal(period.terms[0].jobTitle, 'Lead, "People & Culture"')
  assert.equal(period.terms[0].department.name, 'People, Culture & Belonging')
  assert.equal(period.terms[0].location.name, 'Montréal')
  assert.equal(period.terms[0].manager.id, minaId)
  const fieldValue = ana.customFields.fields.find(item => item.key === 'cost_center')
  assert.equal(fieldValue.value, '140.5')
  assert.equal(fieldValue.history[0].definitionVersionId, field.versionId)
  assert.equal(fieldValue.history[0].effectiveFrom, effectiveFrom)
  assert.deepEqual(ana.customFields.fields.find(item => item.key === 'office_zone').history, [])
  const historicalDate = '2024-09-30'
  const beforeValue = await api(`people/${anaId}?asOf=${historicalDate}`)
  assert.equal(beforeValue.customFields.fields.find(item => item.key === 'cost_center').value, null)
  const priya = await api(`people/${find('priya.iyer@juniper.example')}`)
  assert.equal(priya.employment[0].endDate, '2024-09-30')
  assert.equal(priya.employment[0].terms[0].manager.id, minaId, 'a unique Reports to name can resolve within the report')
  const ren = await api(`people/${find('ren.tanaka@juniper.example')}`)
  assert.equal(ren.employment[0].terms[0].department.id, department, 'an existing Willow department is reused')
  assert.equal(people.find(row => row.id === ren.id).status, 'upcoming')
  assert.equal(people.find(row => row.name === 'Chloé Nguyễn').workEmail, null)

  const repeatedPage = await h.raw('/app/import/preview', { cookie: owner, form })
  assert.equal(repeatedPage.status, 200)
  assert.ok((await repeatedPage.text()).includes(`name="planId" value="${planId}"`), 'repeating the native CSV upload reuses its reviewed plan')
  await transfer.apply({ planId, fingerprint })
  assert.deepEqual(await api('people'), people)
  assert.deepEqual((await api(`people/${anaId}`)).customFields, ana.customFields)

  // The operator API can encode the same CSV in a different bundle shape.
  const comparison = await transfer.plan(bundle, { catchup: true })
  assert.equal(comparison.counts.effects, 0)
  assert.equal(comparison.carry, undefined, 'the owner plan response has no file bytes')
  await transfer.apply(comparison)
  assert.deepEqual(await api('people'), people)
  await transfer.undo(comparison)

  // The worker's CSV row is unchanged when the missing manager joins the
  // export. The new reporting link and the different custom effective date
  // still need review as catch-up changes.
  const managerRow = '4891999999999999999,000058,Rosa,Díaz,,rosa.diaz@juniper.example,01/05/2019,,Employed,Support Lead,Support,Montréal,Full time,,,,,,410,QC-01'
  const corrected = await transfer.plan({
    ...bundle, employees: file(filename, csv + managerRow + '\r\n', 'text/csv'),
    customEffectiveFrom: historicalDate, customColumn_cost_center: 'Employee Number', customColumn_office_zone: 'Office zone',
  }, { catchup: true })
  await transfer.apply(corrected)
  const chloeId = people.find(person => person.name === 'Chloé Nguyễn').id
  const rosaId = (await api('people')).find(person => person.workEmail === 'rosa.diaz@juniper.example').id
  assert.equal((await api(`people/${chloeId}`)).employment[0].terms[0].manager.id, rosaId)
  const historicalFields = (await api(`people/${anaId}?asOf=${historicalDate}`)).customFields.fields
  assert.equal(historicalFields.find(item => item.key === 'cost_center').value, '41')
  const zone = historicalFields.find(item => item.key === 'office_zone')
  assert.equal(zone.value, 'QC-05')
  assert.equal(zone.history[0].definitionVersionId, oldField.versionId)
  assert.equal(zone.currentDefinition.retired, true)
  assert.equal((await api(`people/${anaId}`)).customFields.fields.find(item => item.key === 'cost_center').value, '140.5')
  await transfer.undo(corrected)
  assert.deepEqual(await api('people'), people)
  assert.deepEqual((await api(`people/${anaId}`)).customFields, ana.customFields)

  const other = await harness({ bindings: { OWNER_EMAIL: 'owner@another-company.example' } })
  try {
    const otherOwner = await start(other, 'Another Company')
    const anotherTransfer = imports(other, otherOwner, 'hibob')
    await imports(other, owner, 'hibob').request('status', { planId }, 401)
    await anotherTransfer.request('status', { planId }, 404)
    await anotherTransfer.request('plan', { uploadId }, 404)
    await other.api(`people/${anaId}`, otherOwner, undefined, 404)
    assert.deepEqual(await other.api('people', otherOwner), [])
    await other.api('location.create', otherOwner, { name: 'Montréal', timezone: 'America/Toronto', workState: 'QC' })
    const otherPlan = await anotherTransfer.plan(bundle)
    await anotherTransfer.apply(otherPlan)
    const otherPeople = await other.api('people', otherOwner)
    assert.ok(otherPeople.some(person => person.workEmail === 'ana.lopez@juniper.example'), 'same export belongs only to its applying installation')
    await anotherTransfer.undo(otherPlan)
    assert.deepEqual(await other.api('people', otherOwner), [])
    assert.deepEqual(await api('people'), people, 'undo in the other installation leaves this company intact')
    const reimported = await anotherTransfer.plan(bundle)
    await anotherTransfer.apply(reimported)
    const former = otherPeople.find(person => person.workEmail === 'priya.iyer@juniper.example').id
    assert.equal((await other.api(`people/${former}`, otherOwner)).status, 'former')
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(Date.now())
    await other.api('retention.adopt', otherOwner, { version: '2026-10-21' })
    await other.api('retention.state', otherOwner, { state: 'QC', decision: 'none' })
    await other.api('erasure.request', otherOwner, { person: former, source: 'own_request', receivedOn: today })
    const erasure = await other.api(`erasure/preview?person=${former}`, otherOwner)
    assert.deepEqual(erasure.blockers, [])
    const receipt = await other.api('erasure.confirm', otherOwner, { person: former, digest: erasure.digest })
    const refused = await anotherTransfer.plan(bundle, { status: 409 })
    assert.equal(refused.error, 'erased_import_source')
    assert.ok(JSON.stringify(refused).includes(receipt.receipt), 'the erased Bob source ID cannot be imported again')
    const referenced = await anotherTransfer.plan({
      employees: file('reports-only.csv', heading + ",Manager's ID\n200,Lee,Chen,2024-08-01,Coordinator,4891000000000000003\n"),
    }, { status: 409 })
    assert.equal(referenced.error, 'erased_import_source', 'a manager ID cannot reintroduce the erased worker through another row')
    const fenced = await anotherTransfer.request('undo', { planId: reimported.planId }, 409)
    assert.equal(fenced.error, 'import_withdrawn_by_erasure')
    await other.api(`people/${former}`, otherOwner, undefined, 404)
    assert.deepEqual(await api('people'), people, 'erasure in the other installation leaves this company intact')
  } finally { await other.close() }

  const undone = await h.raw('/app/import/execute', { cookie: owner, form: formFor({ source: 'hibob', action: 'undo', planId }) })
  assert.equal(undone.status, 303)
  assert.deepEqual(await api('people'), [])
  const baseline = await transfer.plan(bundle)
  const reapplied = await transfer.apply(baseline)
  const deferred = await api('import.access', { job: reapplied.job.id, choice: 'defer', reason: 'Complete cutover review first' })
  assert.equal(deferred.deferred.length, people.length)
  assert.deepEqual(deferred.invited, [])
  await api('customField.write', { person: anaId, effectiveFrom, values: { cost_center: '150' } })
  const blockedByValue = await transfer.request('undo', { planId: baseline.planId }, 409)
  assert.equal(blockedByValue.error, 'undo_blocked')
  await api('access.give', { person: minaId })
  const manager = await h.signIn('mina.okafor@juniper.example', { requested: true })
  const scoped = await h.api(`people/${anaId}`, manager)
  assert.ok(!JSON.stringify(scoped).includes('140.5'), 'manager cannot see a restricted imported value')
  await imports(h, manager, 'hibob').request('status', { planId: baseline.planId }, 401)
  const blocked = await transfer.request('undo', { planId: baseline.planId }, 409)
  assert.equal(blocked.error, 'undo_blocked')
  console.log('MIGRATE-001 HiBob import passed')
} finally { await h.close() }
