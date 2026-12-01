import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { file, harness } from './harness.mjs'
import { imports } from './import-transport.mjs'

async function configure(h, name) {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Installation owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  assert.equal((await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
  await h.api('employer.configure', owner, { name, timezone: 'America/Los_Angeles', country: 'US', currency: 'USD' })
  return owner
}

const h = await harness()
try {
  const owner = await configure(h, 'Northbank Cooperative')
  const transfer = imports(h, owner, 'rippling')
  const csv = await readFile(new URL('./fixtures/rippling-employee-report.csv', import.meta.url), 'utf8')
  const filename = 'Employee Census.csv'
  const bundle = { employees: file(filename, csv), customColumn_region: 'Region code', customEffectiveFrom: '2025-06-01' }
  const definition = { key: 'region', label: 'Internal region', type: 'text', classification: 'hr', required: true,
    effectiveFrom: '2025-01-01', validation: { minLength: 5, maxLength: 6 }, employeeRead: false, managerRead: false, retired: false }
  await h.api('customField.define', owner, { definition })
  const plan = await transfer.plan(bundle)
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now())
  const upcoming = Number(today < '2027-01-11')
  assert.deepEqual(plan.people, { active: 8 - upcoming, former: 1, upcoming })
  assert.deepEqual(await h.api('people', owner), [], 'the preview makes no employee or employment writes')
  assert.ok(plan.gaps.includes('Unmapped column: Team'))
  assert.ok(!plan.gaps.includes('Unmapped column: Region code'))
  assert.ok(!plan.create.departments.includes('Reject This Department'))
  const rejections = plan.rejected.map(item => item.reason).join('\n')
  for (const reason of [/duplicate of row 3/, /missing or unreadable Start Date/, /former employee needs an End Date/,
    /missing Employee ID/, /work email also used by row 3/, /employee number also used by row 3/, /missing Title/, /custom field: required_field_value/]) {
    assert.match(rejections, reason)
  }
  assert.ok(plan.attention.some(item => item.reason.includes('unreadable date of birth')))
  const wrongSource = imports(h, owner)
  await wrongSource.request('apply', { planId: plan.planId, reviewedFingerprint: plan.fingerprint }, 404)
  const job = (await transfer.apply(plan)).job
  assert.equal(job.state, 'completed')
  assert.equal((await transfer.reconcile(plan)).ok, true)
  const people = await h.api('people', owner)
  assert.equal(people.length, 9)
  const profile = async (name, cookie = owner) => h.api(`people/${people.find(row => row.name === name).id}`, cookie)
  const adri = await profile('Adri Salazar')
  assert.equal(adri.legalName, 'Adriana Salazar')
  assert.equal(adri.employeeNumber, '00093')
  assert.equal(adri.private.address, '24 Shoreline Ave, Unit 4, Oakland')
  assert.equal(adri.current.jobTitle, 'Director, People')
  const zoe = await profile('Zoë Dvořák')
  assert.equal(zoe.workEmail, 'zoe@northbank.example')
  assert.equal(zoe.current.manager.id, adri.id)
  assert.equal(zoe.current.jobTitle, 'Lead "People Systems" Engineer')
  assert.equal(zoe.current.department.id, adri.current.department.id)
  assert.equal(zoe.current.location.id, adri.current.location.id)
  assert.equal(zoe.employment[0].startDate, '2020-02-29')
  const region = zoe.customFields.fields.find(field => field.key === 'region')
  assert.equal(region.value, 'US-CA')
  assert.equal(region.history[0].effectiveFrom, '2025-06-01')
  assert.equal((await profile('李 美琳')).employment[0].employmentType, 'part_time')
  assert.equal((await profile('Amira Haddad')).employment[0].endDate, '2024-08-30')
  const newHire = await profile('Yuki Tanaka')
  const beforeStart = await h.api(`people/${newHire.id}?asOf=2027-01-10`, owner)
  assert.equal(beforeStart.employment[0].status, 'upcoming')
  assert.ok(!(await h.api('members', owner)).some(member => member.email === zoe.workEmail), 'import grants no sign-in')
  const repeat = await transfer.plan(bundle)
  assert.equal((await transfer.apply(repeat)).job.id, job.id)
  assert.deepEqual(await h.api('people', owner), people)
  assert.deepEqual((await profile('Zoë Dvořák')).customFields, zoe.customFields)

  const updatedCsv = csv.replace(/^(94,Zoë Dvořák,.*),US-CA$/m, '$1,US-OR')
  const catchup = await transfer.plan({ ...bundle, employees: file(filename, updatedCsv) }, { catchup: true })
  await transfer.apply(catchup)
  const updated = (await profile('Zoë Dvořák')).customFields.fields.find(field => field.key === 'region')
  assert.equal(updated.value, 'US-OR')
  assert.deepEqual(updated.history.map(entry => entry.value).sort(), ['US-CA', 'US-OR'])
  await transfer.undo(catchup)
  assert.deepEqual((await profile('Zoë Dvořák')).customFields, zoe.customFields)

  const other = await harness({ bindings: { OWNER_EMAIL: 'owner@shoreworks.example' } })
  try {
    const otherOwner = await configure(other, 'Shoreworks Studio')
    const otherTransfer = imports(other, otherOwner, 'rippling')
    await otherTransfer.request('plan', { uploadId: await transfer.upload(bundle) }, 404)
    await otherTransfer.request('status', { planId: plan.planId }, 404)
    await other.api(`people/${zoe.id}`, otherOwner, undefined, 404)
    await imports(other, owner, 'rippling').request('status', { planId: plan.planId }, 401)
    assert.deepEqual(await other.api('people', otherOwner), [])
    assert.deepEqual(await other.api('imports', otherOwner), [])
  } finally {
    await other.close()
  }

  assert.equal((await transfer.undo(plan)).job.state, 'undone')
  assert.deepEqual(await h.api('people', owner), [], 'undo includes imported custom fields')
  assert.equal((await h.raw('/app/import', { cookie: owner })).status, 200)
  const upload = new FormData()
  upload.set('source', 'rippling')
  upload.set('employees', new Blob([csv], { type: 'text/csv' }), filename)
  upload.set('customColumn_region', 'Region code')
  upload.set('customEffectiveFrom', '2025-06-01')
  const preview = await h.raw('/app/import/preview', { cookie: owner, form: upload })
  const html = await preview.text()
  assert.equal(preview.status, 200, html.slice(-500))
  assert.match(html, /Rippling · Employee Census.csv/)
  const apply = new URLSearchParams({ source: 'rippling', action: 'apply',
    planId: html.match(/name="planId" value="([^"]+)"/)[1], fingerprint: html.match(/name="fingerprint" value="([^"]+)"/)[1] })
  assert.equal((await h.raw('/app/import/execute', { cookie: owner, form: apply })).status, 303)
  assert.equal((await h.api('people', owner)).length, 9)
  assert.equal((await h.api('imports', owner)).find(item => item.planId === apply.get('planId')).source, 'rippling')
  await h.api('person.update', owner, { person: zoe.id, revision: (await profile('Zoë Dvořák')).revision,
    legalName: zoe.legalName, preferredName: 'Z.', workEmail: zoe.workEmail, employeeNumber: zoe.employeeNumber })
  assert.equal((await transfer.request('undo', { planId: apply.get('planId') }, 409)).error, 'undo_blocked')
  console.log('MIGRATE-001 Rippling CSV preview, apply, repeat, installation isolation and guarded undo passed')
} finally {
  await h.close()
}
