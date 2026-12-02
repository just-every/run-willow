// Base custody and repeat-import quarantine through the shared public door.
import assert from 'node:assert/strict'
import { today } from './regression-fixture.mjs'
import { file } from './harness.mjs'
import { employeesCsv } from './fixtures.mjs'
import { findText, originalPayloadCount } from './retention-counts.mjs'
import { browserEvidence } from './retention-browser.mjs'
import { imports } from './import-transport.mjs'

export async function importErasure(h, owner, f, transfer, planned, person, directory) {
  const api = f.api
  const job = (await api('imports')).find(row => row.planId === planned.planId).id
  assert.ok(await originalPayloadCount(directory, job) > 0, 'the import starts with retained original bytes')
  await api('erasure.request', { person: person.id, source: 'own_request', receivedOn: today })
  const preview = await api(`erasure/preview?person=${person.id}`)
  assert.deepEqual(preview.blockers, [])
  assert.ok(preview.items.some(row => row.id.startsWith('import_') && row.disposition === 'redacted'))
  const keptPeople = (await api('people')).filter(row => row.id !== person.id)
  const erased = await api('erasure.confirm', { person: person.id, digest: preview.digest })
  await api(`people/${person.id}`, undefined, 404)
  assert.equal(await originalPayloadCount(directory, job), 0, 'all opaque job originals are withdrawn, including unmapped ZIP bytes')
  const found = await findText(directory, [person.id, 'Juno Ashby', 'juno.ashby@example.com', 'E104'])
  assert.deepEqual(Object.keys(found), ['wl_retained_records'], `import originals, plans, provenance and history no longer hold the identity: ${JSON.stringify(found)}`)
  assert.deepEqual(await api('people'), keptPeople, 'the other imported people are unchanged')
  const repeat = await transfer.plan({ employees: file('employees.csv', employeesCsv({ conflictingEmail: 'nobody@example.com' })), schedule: f.schedule }, { status: 409 })
  assert.equal(repeat.error, 'erased_import_source')
  assert.ok(JSON.stringify(repeat).includes(erased.receipt))
  assert.ok(!JSON.stringify(repeat).includes('Juno'))
  const roster = employeesCsv({ conflictingEmail: 'nobody@example.com' }).replace(/^104,.*\r?\n/m, '')
  const historyOnly = await transfer.plan({
    employees: file('employees.csv', roster),
    compensationHistory: file('compensation-history.csv',
      'id,employeeId,startDate,rate,type\r\n4021,104,2020-01-01,76000,Salary\r\n'),
  }, { status: 409 })
  assert.equal(historyOnly.error, 'erased_import_source', 'the history row ID cannot hide an erased employee ID')
  assert.ok(JSON.stringify(historyOnly).includes(erased.receipt))
  const peer = { eeid: '910', firstName: 'Peer', lastName: 'Review', hireDate: '2020-01-01',
    jobInformationJobTitle: 'Analyst', supervisorEid: '104' }
  const managerOnly = await transfer.plan({ employees: file('peers.json', JSON.stringify({
    fields: Object.keys(peer).map(name => ({ name })), data: [peer], aggregations: [],
    pagination: { total_records: 1, current_page: 1, total_pages: 1 },
  })) }, { status: 409 })
  assert.equal(managerOnly.error, 'erased_import_source')
  assert.ok(managerOnly.details.receipts.includes(erased.receipt))
  const afterRepeat = await findText(directory, ['juno.ashby@example.com', 'E104'])
  assert.deepEqual(Object.keys(afterRepeat), ['wl_retained_records'], 'a refused repeat leaves no newly uploaded unsanitized original')
  const status = (await api('imports')).find(row => row.planId === planned.planId)
  assert.ok(status.blockers.some(row => row.kind === 'erasure' && row.target === erased.receipt), 'the owner sees the named erasure fence before trying undo')
  const undo = await transfer.request('undo', { planId: planned.planId }, 409)
  assert.ok(JSON.stringify(undo).includes(erased.receipt), 'undo names the erasure that withdrew its original')
  await browserEvidence(h, owner, [['import-receipt', `/app/retention/receipts/${erased.receipt}`], ['import-history', '/app/import']])
}

export async function ripplingErasure(h, owner, f, directory) {
  const api = f.api
  const transfer = imports(h, owner, 'rippling')
  const header = 'Employee ID,Employee,Work Email,Start Date,End Date,Title,Manager - Work Email,Manager Email\n'
  const email = 'jules.hart@rippling-fixture.example'
  const manager = `rpm-014,Jules Hart,${email},2018-07-12,2020-12-10,Team lead,,\n`
  const worker = `rpm-015,Mae Brooks,mae@rippling-fixture.example,2019-06-05,,Analyst,${email},${email}\n`
  const source = csv => ({ employees: file('employee-grid.csv', header + csv) })
  const planned = await transfer.plan(source(manager + worker))
  const { job } = await transfer.apply(planned)
  const person = (await api('people')).find(row => row.workEmail === email)
  const peer = (await api('people')).find(row => row.workEmail === 'mae@rippling-fixture.example')
  assert.ok(person && peer)
  assert.ok(await originalPayloadCount(directory, job.id) > 0)
  await api('erasure.request', { person: person.id, source: 'own_request', receivedOn: today })
  const preview = await api(`erasure/preview?person=${person.id}`)
  assert.deepEqual(preview.blockers, [])
  const erased = await api('erasure.confirm', { person: person.id, digest: preview.digest })
  assert.equal(await originalPayloadCount(directory, job.id), 0)
  assert.ok((await api('people')).some(row => row.id === peer.id))
  const custody = Object.keys(await findText(directory, [email, 'Jules Hart']))
  assert.ok(custody.every(table => table === 'wl_retained_records'), `the erased identity is absent from ordinary stores: ${custody}`)
  for (const csv of [manager, worker.replace(`,${email},`, ',,')]) {
    const refused = await transfer.plan(source(csv), { status: 409 })
    assert.equal(refused.error, 'erased_import_source')
    assert.ok(JSON.stringify(refused).includes(erased.receipt))
  }
  assert.equal((await transfer.request('undo', { planId: planned.planId }, 409)).error, 'import_withdrawn_by_erasure')
}
