// EEO-004: legal-entity snapshots through Willow's native forms and JSON doors.
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { fixture } from './regression-fixture.mjs'

const h = await harness()
const runs = 'eeo/runs'
const dates = { from: '2025-10-01', to: '2025-12-31' }
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Olive Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const { api, join, staff } = await fixture(h, owner)
  const hr = staff.hr.cookie, manager = staff.managera.cookie
  const asHr = (path, body, status) => h.api(path, hr, body, status)
  const createEntity = async name => {
    const { id } = await api('entity.create', { name })
    return { id, name }
  }
  const east = await createEntity('East Willow LLC')
  const west = await createEntity('West Willow LLC')
  const site = await api('location.create', { name: 'Shared office', timezone: 'UTC', workState: 'NY' })
  await asHr('eeo.title', { title: 'Technician', category: 'technicians' })
  await asHr('eeo.establishment', { location: site.id, address: '1 Example Street', naics: '541511', headquarters: true })

  const hire = async (name, entity, employmentType) => {
    const { person, period } = await join(name, {
      startDate: '2025-09-01', jobTitle: 'Technician', locationId: site.id, employmentType, managerPersonId: staff.managera.person,
    })
    if (entity) await asHr('period.entity', { period, entity: entity.id })
    const { employment } = await asHr(`people/${person}`)
    return { person, path: `/app/people/${person}`, input: { period, revision: employment.find(row => row.id === period).revision } }
  }
  const eastEmployee = await hire('east-employee', east, 'fixed_term')
  const westEmployee = await hire('west-employee', west, 'full_time')
  const contractor = await hire('east-contractor', east, 'full_time')
  const unknown = await hire('east-unclassified', east, 'part_time')
  const unassigned = await hire('unassigned', null, 'full_time')

  for (const worker of [eastEmployee, westEmployee, unassigned]) await asHr('period.classification', { ...worker.input, classification: 'w2' })
  const contractorPage = await (await h.raw(contractor.path, { cookie: hr })).text()
  assert.match(contractorPage, /action="\/app\/do\/period\.classification"/)
  assert.match(contractorPage, /value="unclassified" selected/)
  const recorded = await h.submit('period.classification', hr, { ...contractor.input, classification: '1099' }, contractor.path)
  assert.equal(recorded.pathname, contractor.path)
  assert.equal(recorded.searchParams.has('error'), false)
  assert.equal((await asHr(`people/${contractor.person}`)).employment[0].workerClassification, '1099')
  await asHr('period.classification', { ...contractor.input, classification: 'w2' }, 409)
  await h.api('period.classification', manager, { ...unknown.input, classification: '1099' }, 403)
  const managerView = await h.api(`people/${contractor.person}`, manager)
  assert.equal(JSON.stringify(managerView).includes('workerClassification'), false)

  await asHr('eeo.run', { ...dates, entity: east.id }, 403)
  await api('eeo.grant', { member: staff.hr.member, enabled: true })
  await asHr('eeo.run', dates, 400)
  await asHr('eeo.run', { ...dates, entity: 'unknown-entity' }, 404)
  const runIndex = await (await h.raw(`/app/${runs}`, { cookie: hr })).text()
  assert.match(runIndex, /<select[^>]+name="entity"[^>]+required/)
  for (const entity of [east, west]) assert.ok(runIndex.includes(`<option value="${entity.id}">${entity.name}</option>`))

  const eastForm = await h.submit('eeo.run', hr, { ...dates, entity: east.id }, `/app/${runs}/{id}`)
  assert.equal(eastForm.searchParams.has('error'), false)
  assert.match(eastForm.pathname, /^\/app\/eeo\/runs\/[\w-]+$/)
  const eastPath = eastForm.pathname.slice('/app/'.length)
  const westRun = await asHr('eeo.run', { ...dates, entity: west.id })
  const westPath = `${runs}/${westRun.id}`
  const eastFirst = await asHr(eastPath), westFirst = await asHr(westPath)
  for (const [report, entity, count] of [[eastFirst, east, 2], [westFirst, west, 1]]) {
    assert.deepEqual(report.entity, entity)
    assert.equal(report.reconciles, true)
    assert.equal(report.roster, count)
    assert.equal(report.cells.reduce((sum, cell) => sum + cell.count, 0), count)
    assert.deepEqual(report.establishments, [{ id: site.id, name: site.name, count }])
  }
  assert.deepEqual(eastFirst.excluded.map(row => [row.person.id, row.reason]), [[contractor.person, 'contractor_1099']])
  assert.deepEqual(westFirst.excluded, [])
  assert.ok(eastFirst.runFlags.includes('unassigned_legal_entity'))
  assert.ok(westFirst.runFlags.includes('unassigned_legal_entity'))
  assert.deepEqual((await asHr(`${eastPath}/people`)).people.map(row => [row.id, row.workerClassification]), [[eastEmployee.person, 'w2'], [unknown.person, null]])
  assert.deepEqual((await asHr(`${westPath}/people`)).people.map(row => row.id), [westEmployee.person])
  assert.equal(eastFirst.flags.find(row => row.flag === 'unclassified_worker').count, 1)
  assert.deepEqual((await asHr(`${eastPath}/people?flag=unclassified_worker`)).people.map(row => row.id), [unknown.person])
  const reportPage = await (await h.raw(eastForm.pathname, { cookie: hr })).text()
  for (const text of [east.name, 'Worker classification needs review', '1099 contractor']) assert.ok(reportPage.includes(text))
  assert.equal(reportPage.includes(west.name), false)
  const aggregate = await api(`${eastPath}/aggregate`)
  assert.deepEqual(aggregate.entity, east)
  const total = aggregate.tables.find(table => table.scope === 'company')
  assert.deepEqual([total.name, total.suppressed, total.total, total.cells], [east.name, true, null, []])

  await asHr('period.entity', { period: unassigned.input.period, entity: west.id })
  await asHr('period.classification', { ...unknown.input, classification: '1099' })
  const corrected = await asHr('eeo.run', { ...dates, entity: east.id })
  const latest = await asHr(`${runs}/${corrected.id}`)
  assert.equal(latest.roster, 1)
  assert.equal(latest.runFlags.includes('unassigned_legal_entity'), false)
  assert.equal(latest.flags.some(row => row.flag === 'unclassified_worker'), false)
  assert.deepEqual(latest.excluded.map(row => [row.person.id, row.reason]), [[contractor.person, 'contractor_1099'], [unknown.person, 'contractor_1099']])
  assert.deepEqual(await asHr(eastPath), eastFirst)
  assert.deepEqual(await asHr(westPath), westFirst)
  assert.deepEqual((await asHr(`${eastPath}/people?flag=unclassified_worker`)).people.map(row => row.id), [unknown.person])

  await h.api('eeo.run', manager, { ...dates, entity: east.id }, 403)
  for (const path of [runs, eastPath, `${eastPath}/people`, `${eastPath}/aggregate`]) {
    await h.api(path, manager, undefined, 403)
    assert.equal((await h.raw(`/app/${path}`, { cookie: manager })).status, 403)
  }
  console.log('EEO-004 legal-entity snapshots: passed')
} finally { await h.close() }
