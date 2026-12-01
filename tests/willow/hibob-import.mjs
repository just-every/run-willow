// MIGRATE-001: a downloaded Bob General report through the native move-in doors.
import assert from 'node:assert/strict'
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
    key: 'office_zone', id: oldField.id, label: 'Office zone', classification: 'general', type: 'text', effectiveFrom: effectiveFrom,
    validation: { maxLength: 12 }, required: false, employeeRead: true, managerRead: false, retired: true,
  } })
  const badHeaders = await transfer.plan({ employees: file('wrong.csv', 'Employee ID,First name,Surname\n1,Jane,Smith\n') }, { status: 400 })
  assert.equal(badHeaders.error, 'hibob_headers')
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
    'work email already used', 'manager is absent, rejected or ambiguous', 'unreadable Date of birth',
    'Columns without a Willow mapping: Office zone',
  ]) assert.ok(page.includes(msg), msg)
  assert.ok(!page.includes('Unmapped team'), 'rejected workers contribute no departments')
  assert.deepEqual(await api('people'), [], 'review changes no people')
  const htmlInput = name => page.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1]
  const planId = htmlInput('planId'), fingerprint = htmlInput('fingerprint')
  assert.ok(planId && fingerprint)
  await transfer.request('apply', { planId, reviewedFingerprint: '0'.repeat(64) }, 409)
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
  assert.equal(fieldValue.definitionVersionId, field.versionId)
  assert.equal(fieldValue.history[0].effectiveFrom, effectiveFrom)
  assert.ok(!ana.customFields.fields.some(item => item.key === 'office_zone'))
  const priya = await api(`people/${find('priya.iyer@juniper.example')}`)
  assert.equal(priya.employment[0].endDate, '2024-09-30')
  assert.equal(priya.employment[0].terms[0].manager.id, minaId, 'a unique Reports to name can resolve within the report')
  const ren = await api(`people/${find('ren.tanaka@juniper.example')}`)
  assert.equal(ren.employment[0].terms[0].department.id, department, 'an existing Willow department is reused')
  assert.equal(people.find(row => row.id === ren.id).status, 'upcoming')
  assert.equal(people.find(row => row.name === 'Chloé Nguyễn').workEmail, null)

  const repeat = await transfer.plan(bundle)
  await transfer.apply(repeat)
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
    const otherPlan = await anotherTransfer.plan(bundle)
    await anotherTransfer.apply(otherPlan)
    const otherPeople = await other.api('people', otherOwner)
    assert.ok(otherPeople.some(person => person.workEmail === 'ana.lopez@juniper.example'), 'same export belongs only to its applying installation')
    await anotherTransfer.undo(otherPlan)
    assert.deepEqual(await other.api('people', otherOwner), [])
    assert.deepEqual(await api('people'), people, 'undo in the other installation leaves this company intact')
  } finally { await other.close() }

  const undone = await h.raw('/app/import/execute', { cookie: owner, form: formFor({ source: 'hibob', action: 'undo', planId }) })
  assert.equal(undone.status, 303)
  assert.deepEqual(await api('people'), [])
  const baseline = await transfer.plan(bundle)
  await transfer.apply(baseline)
  await api('access.give', { person: minaId })
  const manager = await h.signIn('mina.okafor@juniper.example', { requested: true })
  const scoped = await h.api(`people/${anaId}`, manager)
  assert.ok(!JSON.stringify(scoped).includes('140.5'), 'manager cannot see a restricted imported value')
  await imports(h, manager, 'hibob').request('status', { planId: baseline.planId }, 403)
  const blocked = await transfer.request('undo', { planId: baseline.planId }, 409)
  assert.equal(blocked.error, 'undo_blocked')
  console.log('MIGRATE-001 HiBob import passed')
} finally { await h.close() }
