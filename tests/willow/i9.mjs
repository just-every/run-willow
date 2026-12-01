// US-001: native Form I-9 work and restricted signed revisions through the built Worker.
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { publishTemplate } from './publish-template.mjs'
import { today, day } from './regression-fixture.mjs'

const h = await harness()
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Olive Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  assert.equal((await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
  const api = (path, body, status) => h.api(path, owner, body, status)
  await api('employer.configure', { name: 'Test employer', timezone: 'UTC', country: 'US', currency: 'USD' })
  const location = await api('location.create', { name: 'California office', timezone: 'America/Los_Angeles', workState: 'CA' })
  const recipe = { kind: 'joiner', name: 'US onboarding', taskTitle: ['Prepare workspace'], taskAssignee: ['hr'], taskDueDays: ['0'] }
  const template = await publishTemplate(h, owner, recipe)
  const hireFields = { template: template.id, startDate: day(-10), employmentType: 'full_time', jobTitle: 'Coordinator', locationId: location.id }
  const manager = await api('joiner.start', { ...hireFields, legalName: 'Morgan Manager', workEmail: 'manager@example.com' })
  await api('access.give', { person: manager.person })
  const managerCookie = await h.signIn('manager@example.com', { requested: true })
  const hr = await api('joiner.start', { ...hireFields, legalName: 'River Representative', workEmail: 'representative@example.com' })
  const hrMember = await api('access.give', { person: hr.person })
  await h.signIn('representative@example.com', { requested: true })
  await api('member.permissions', { member: hrMember.id, permissions: ['people.manage'] })
  const hrCookie = await h.signIn('representative@example.com')
  const ownerMember = (await api('me')).id
  const directory = await h.raw('/app/people', { cookie: owner })
  assert.match(await directory.text(), /name="i9Representative"/)
  const fields = { ...hireFields, legalName: 'Ellis Example', workEmail: 'employee@example.com', managerPersonId: manager.person, i9Representative: hrMember.id, i9Section2Due: day(-7) }
  await h.api('joiner.start', hrCookie, fields, 403)
  assert.equal((await api('joiner.start', { ...fields, locationId: '' }, 400)).error, 'i9_us_worksite_required')
  const created = await h.submit('joiner.start', owner, fields, '/app/cases/{id}')
  assert.ok(created.searchParams.has('notice'))
  const joiner = created.pathname.split('/').at(-1)
  const getCase = cookie => h.api(`cases/${joiner}`, cookie)
  const employee = (await getCase(owner)).person.id
  await api('access.give', { person: employee })
  const employeeCookie = await h.signIn('employee@example.com', { requested: true })
  const i9 = `preboarding/i9/${joiner}`, page = `/app/${i9}`
  const getI9 = (cookie, history = '', status) => h.api(i9 + history, cookie, undefined, status)
  const form = (section, cookie, body) => h.submit(section, cookie, body, page)

  const tasks = (await getCase(hrCookie)).tasks
  const first = tasks.find(task => task.action === 'i9_section1')
  const second = tasks.find(task => task.action === 'i9_section2')
  assert.equal(first.dueDate, hireFields.startDate)
  assert.equal(second.dueDate, fields.i9Section2Due)
  assert.deepEqual(second.blockedBy.map(task => task.id), [first.id])
  assert.ok((await h.api('tasks', employeeCookie)).some(task => task.id === first.id))
  const followup = async () => (await h.api('work', hrCookie)).items.find(item => item.source === `i9-task:${second.id}`)
  const scheduled = await followup()
  assert.equal(scheduled.owner, hrMember.id)
  const schedule = { source: scheduled.source, revision: scheduled.revision, owner: hrMember.id, nextAction: 'Review the documents with the employee' }
  assert.equal((await h.api('work.schedule', hrCookie, { ...schedule, dueDate: day(-11) }, 400)).error, 'i9_due_before_start')
  await h.api('work.schedule', hrCookie, { ...schedule, dueDate: day(-6) })
  assert.equal((await getCase(hrCookie)).tasks.find(task => task.id === second.id).dueDate, day(-6))
  await api('work.policy', { offsets: '0', quietStart: 0, quietEnd: 0, defaultDays: 1 })
  await api('connections.notices', { enabled: true })
  await api('work.run', {})
  assert.deepEqual((await followup()).deliveries, [], 'The Section 2 reminder waits for Section 1')
  assert.equal((await h.api('tasks', managerCookie)).some(task => task.id === second.id), false)
  assert.equal((await api('case.complete', { case: joiner }, 409)).error, 'tasks_open')
  assert.equal((await h.api('task.complete', hrCookie, { task: second.id, evidence: 'Bypassed signing' }, 409)).error, 'i9_signature_required')
  const waiting = await h.raw(page, { cookie: hrCookie })
  const waitingBody = await waiting.text()
  assert.equal(waiting.status, 200)
  assert.match(waitingBody, /Waiting for the employee to sign Section 1/)
  assert.doesNotMatch(waitingBody, /action="\/app\/do\/i9\.section2"/)

  const representative = {
    case: joiner, version: 0, sectionOneVersion: 0, signedName: 'River Representative', attest: 'yes',
    documentPath: 'bc', bTitle: 'Driver license', bIssuer: 'California', bNumber: 'INVENTED-LICENSE',
    cTitle: 'Birth certificate', cIssuer: 'California', cNumber: 'INVENTED-CERTIFICATE',
    representativeTitle: 'HR', employerName: 'Test employer', employerAddress: '4 Fictional Way',
    employerCity: 'Oakland', employerState: 'CA', employerZip: '94601',
  }
  const eVerify = { case: joiner, version: 0, status: 'submitted', reference: 'EXAMPLE-EXTERNAL-CASE' }
  assert.equal((await h.api('i9.section2', hrCookie, representative, 409)).error, 'i9_section1_required')
  assert.equal((await h.api('i9.everify', hrCookie, eVerify, 409)).error, 'i9_signatures_required')

  const section1 = {
    case: joiner, version: 0, firstName: 'Ellis', lastName: 'Example', address: '8 Fictional Way',
    city: 'Oakland', state: 'CA', zip: '94601', birthDate: '1994-09-25', citizenship: 'citizen',
    signedName: 'Ellis Example', attest: 'yes',
  }
  const employeeCase = await h.raw(`/app/cases/${joiner}`, { cookie: employeeCookie })
  assert.ok((await employeeCase.text()).includes(`href="${page}"`))
  await h.api('i9.section1', hrCookie, section1, 404)
  assert.ok((await form('i9.section1', employeeCookie, section1)).searchParams.has('notice'))
  await h.api('i9.section1', employeeCookie, section1, 409)
  await h.api('i9.section2', employeeCookie, { ...representative, sectionOneVersion: 1 }, 404)
  await h.api('i9.section2', hrCookie, { ...representative, sectionOneVersion: 1, cNumber: '' }, 400)

  // A reviewed recipe upgrade preserves the pinned I-9 work and its existing dependency.
  const next = await publishTemplate(h, owner, { ...recipe, family: template.family, taskTitle: ['Prepare workspace and checklist'] })
  const review = await api('case.upgrade.preview', { case: joiner, template: next.id })
  assert.deepEqual(review.detail.retainedI9.map(task => task.id), [first.id, second.id])
  await api('case.upgrade', { review: review.id })
  assert.deepEqual((await getCase(hrCookie)).tasks.find(task => task.id === second.id).blockedBy, [])
  await api('work.run', {})
  assert.deepEqual((await followup()).deliveries.map(delivery => delivery.status), ['accepted'])
  assert.ok((await form('i9.section2', hrCookie, { ...representative, sectionOneVersion: 1 })).searchParams.has('notice'))
  await h.api('i9.everify', hrCookie, eVerify)
  await h.api('i9.everify', hrCookie, { ...eVerify, version: 1, status: 'mismatch' })
  await api('task.complete', { task: (await getCase(owner)).tasks.find(task => task.title === 'Prepare workspace and checklist').id })
  await api('case.complete', { case: joiner })

  const correction = { ...section1, version: 1, address: '9 Fictional Way', correctionReason: 'Corrected street number' }
  await h.api('i9.section1', employeeCookie, correction)
  assert.equal((await getCase(owner)).status, 'open')
  assert.equal((await getCase(owner)).tasks.find(task => task.id === second.id).status, 'open')
  const reopened = await h.raw(page, { cookie: hrCookie })
  assert.match(await reopened.text(), /Superseded revision/)
  await api('work.run', {})
  await api('work.run', {})
  assert.deepEqual((await followup()).deliveries.map(delivery => delivery.status), ['accepted', 'accepted'], 'Reopened work starts a fresh reminder cycle without duplicate delivery')
  assert.equal((await h.api('i9.section2', hrCookie, { ...representative, version: 1, sectionOneVersion: 1 }, 409)).error, 'stale')
  await h.api('i9.section2', hrCookie, { ...representative, version: 1, sectionOneVersion: 2, bNumber: 'CORRECTED-LICENSE', correctionReason: 'Re-examined against corrected Section 1' })
  await api('case.complete', { case: joiner })

  const current = await getI9(hrCookie)
  assert.equal(current.revisions[0].fields.address, correction.address)
  assert.equal(current.revisions[1].sectionOneVersion, 2)
  assert.deepEqual(current.eVerify.map(event => event.status), ['mismatch', 'submitted'])
  assert.equal((await getI9(employeeCookie)).eVerify, undefined)
  assert.equal((await getI9(hrCookie, '?section=1&version=1')).revisions[0].fields.address, section1.address)
  const historical = await getI9(hrCookie, '?section=2&version=1')
  assert.equal(historical.revisions[0].fields.bNumber, representative.bNumber)
  assert.equal(historical.revisions[0].sectionOneVersion, 1)
  assert.equal(historical.revisions[0].signedName, representative.signedName)
  const privatePage = await h.raw(page + '?section=2&version=1', { cookie: hrCookie })
  assert.match(privatePage.headers.get('cache-control') ?? '', /\bno-store\b/)
  assert.match(await privatePage.text(), /INVENTED-LICENSE/)

  // Managers can open the joiner case without opening any signed section.
  const managerCase = await getCase(managerCookie)
  assert.equal(managerCase.status, 'completed')
  assert.doesNotMatch(JSON.stringify(managerCase), /Fictional Way|INVENTED-LICENSE|CORRECTED-LICENSE|EXAMPLE-EXTERNAL-CASE/)
  for (const history of ['', '?section=1&version=1', '?section=1&version=2', '?section=2&version=1', '?section=2&version=2']) {
    await getI9(managerCookie, history, 404)
    const denied = await h.raw(page + history, { cookie: managerCookie })
    assert.equal(denied.status, 404)
    assert.doesNotMatch(await denied.text(), /Fictional Way|INVENTED-LICENSE|CORRECTED-LICENSE/)
  }
  await getI9(owner, '', 404)
  await api('i9.assign', { case: joiner, previous: hrMember.id, representative: ownerMember })
  await getI9(hrCookie, '?section=2&version=1', 404)
  assert.equal((await getI9(owner, '?section=2&version=1')).revisions[0].signedName, representative.signedName)

  // Signed revisions and E-Verify events follow the native I-9 hold and erasure path.
  const leaver = await publishTemplate(h, owner, { ...recipe, kind: 'leaver', name: 'Departure' })
  const depart = async (period, endDate) => {
    const departure = await api('leaver.start', { period, template: leaver.id, endDate, reason: 'Departed' })
    await api('task.complete', { task: (await api(`cases/${departure.case}`)).tasks[0].id })
    await api('case.complete', { case: departure.case })
  }
  await depart((await getCase(owner)).period, day(-5))
  const rehire = await api('joiner.start', { ...hireFields, template: next.id, person: employee, startDate: day(-4), i9Representative: hrMember.id })
  await h.api('i9.section1', employeeCookie, { ...section1, case: rehire.case })
  const assignedWork = await api(`erasure/preview?person=${hr.person}`)
  assert.ok(assignedWork.blockers.some(blocker => blocker.kind === 'open_i9_task'))
  await h.api('i9.section2', hrCookie, { ...representative, case: rehire.case, sectionOneVersion: 1 })
  await h.api('i9.everify', hrCookie, { ...eVerify, case: rehire.case, reference: 'EXAMPLE-REHIRE-CASE' })
  await api('task.complete', { task: (await api(`cases/${rehire.case}`)).tasks.find(task => !task.action).id })
  await api('case.complete', { case: rehire.case })
  await depart(rehire.period, day(-1))
  await api('access.end', { person: employee })
  const retention = await api('retention')
  await api('retention.adopt', { version: retention.tableVersion })
  await api('retention.state', { state: 'CA', decision: 'none' })
  const hold = await api('hold.place', { scope: 'record_class', ref: 'i9', reason: 'Retention test', reviewDate: day(30) })
  await api('erasure.request', { person: employee, source: 'own_request', receivedOn: today })
  const preview = await api(`erasure/preview?person=${employee}`)
  assert.deepEqual(preview.blockers, [])
  const [year, month, date] = day(-4).split('-').map(Number)
  const lastDay = new Date(Date.UTC(year + 3, month, 0)).getUTCDate()
  const rehireExpiry = new Date(Date.UTC(year + 3, month - 1, Math.min(date, lastDay))).toISOString().slice(0, 10)
  for (const [id, count] of [['i9_revisions', 6], ['i9_everify_events', 3]]) {
    const item = preview.items.find(row => row.id === id)
    assert.deepEqual([item.class, item.disposition, item.rows, item.hold], ['i9', 'held', count, hold.id])
    assert.equal(item.expiry, rehireExpiry, 'The retention period includes the newer hire')
  }
  await api('erasure.confirm', { person: employee, digest: preview.digest })
  await getI9(owner, '', 404)
  const retained = (await api('retained')).records
  assert.equal(retained.filter(record => record.store === 'i9_revisions' && record.hold === hold.id).length, 6)
  assert.equal(retained.filter(record => record.store === 'i9_everify_events' && record.hold === hold.id).length, 3)
  console.log('US-001 native I-9 passed')
} finally {
  await h.close()
}
