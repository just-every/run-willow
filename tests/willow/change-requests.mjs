// FLOW-004: manager-initiated change requests through HR's approval chains,
// on the production Worker through its JSON, form, page, work and payroll doors.
import assert from 'node:assert/strict'
import { harness, file } from './harness.mjs'
import { fixture, day } from './regression-fixture.mjs'
import { publishTemplate } from './publish-template.mjs'
import { followProof } from './levels-follow.mjs'
import { browserEvidence } from './change-requests-browser.mjs'

const h = await harness()
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Olive Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const f = await fixture(h, owner), s = f.staff, api = f.api
  const as = (who, path, body, status) => h.api(path, s[who].cookie, body, status)
  // managerb manages managera, who manages the employee: managerb is the skip-level approver and holds no pay rights.
  await api('mover.schedule', { period: s.managera.period, effectiveFrom: day(-50), managerPersonId: s.managerb.person, reason: 'Reporting line' })
  for (const who of ['managera', 'managerb']) s[who].cookie = await h.signIn(`${who}@example.com`)
  const mover = await publishTemplate(h, owner, { name: 'Promotion follow-up', kind: 'mover', taskTitle: ['Confirm new title with the team'], taskAssignee: ['hr'], taskDueDays: ['0'] })
  const effective = (() => { const d = new Date(day(31)); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10) })()

  // HR configures chains per request type; nothing can be requested without one.
  await as('managera', 'change.request', { person: s.employee.person, effectiveFrom: effective, reason: 'Promotion', jobTitle: 'Senior specialist', payIncreasePercent: '10' }, 409)
  await as('managera', 'change.chain', { requestType: 'compensation', template: mover.id, stepRole: ['hr'] }, 403)
  await as('hr', 'change.chain', { requestType: 'compensation', template: mover.id, stepRole: ['skip_manager', 'hr', 'payroll'], stepMinIncrease: ['', '', '5'] })
  await as('hr', 'change.chain', { requestType: 'job', template: mover.id, stepRole: ['hr'] })

  // Scope: a manager requests only for a current direct report, never for themselves.
  await as('managera', 'change.request', { person: s.payroll.person, effectiveFrom: effective, reason: 'x', jobTitle: 'Lead' }, 403)
  await as('managera', 'change.request', { person: s.managera.person, effectiveFrom: effective, reason: 'x', jobTitle: 'Lead' }, 403)
  const requested = await as('managera', 'change.request', { person: s.employee.person, effectiveFrom: effective, reason: 'Promotion to senior specialist', jobTitle: 'Senior specialist', payIncreasePercent: '10', attachment: file('case.txt', 'PROMOTION-CASE'), comment: 'Strong year' })
  assert.equal(requested.type, 'compensation')
  assert.deepEqual(requested.steps.map(step => step.role), ['skip_manager', 'hr', 'payroll'], 'FLOW-004 routes to the manager’s manager, then HR, then payroll')
  assert.equal(requested.steps[0].member, s.managerb.member)
  const id = requested.id
  let detail = await as('managera', `change-requests/${id}`)

  // The requester cannot approve; the subject and unrelated members cannot read; only the current step decides.
  await as('managera', 'change.decide', { request: id, state: detail.state, decision: 'approve' }, 403)
  await as('employee', `change-requests/${id}`, undefined, 404)
  await as('ended', `change-requests/${id}`, undefined, 404)
  assert.equal((await h.raw(`/app/changes/${id}?attachment=${detail.attachments[0].sha256}`, { cookie: s.ended.cookie })).status, 404)
  await as('hr', 'change.decide', { request: id, state: detail.state, decision: 'approve' }, 403)
  assert.equal(detail.changes.find(c => c.field === 'Pay').to, '10% change', 'the requester sees the percentage they entered, not amounts')

  await followProof(h,owner,f,id)

  // A skip-level approver without pay rights sees the request with pay withheld, its attachment and its follow-up work.
  const skip = await as('managerb', `change-requests/${id}`)
  assert.ok(skip.mayDecide)
  assert.deepEqual(skip.changes.find(c => c.field === 'Pay'), { field: 'Pay', from: 'Withheld (you cannot read compensation)', to: 'Withheld (you cannot read compensation)', withheld: true })
  // A routed step grants a proposal, not historical/future job-field authority.
  assert.deepEqual(skip.changes.find(c => c.field === 'Job title'), { field: 'Job title', from: 'Withheld', to: 'Withheld' })
  const skipPage = await (await h.raw(`/app/changes/${id}`, { cookie: s.managerb.cookie })).text()
  assert.ok(skipPage.includes('Withheld') && !skipPage.includes('81,234') && !skipPage.includes('89,358') && !skipPage.includes('10%'), 'the page withholds pay too')
  assert.equal(await (await h.raw(`/app/changes/${id}?attachment=${skip.attachments[0].sha256}`, { cookie: s.managerb.cookie })).text(), 'PROMOTION-CASE')
  assert.ok((await as('managerb', 'work')).items.some(item => item.kind === 'change-request' && item.path === `/app/changes/${id}`), 'the current approver owns FLOW-002 work')
  await as('managerb', 'change.decide', { request: id, state: skip.state, decision: 'approve', comment: 'Agreed' })

  // Payroll reads the exact amounts; HR (no pay rights) sends it back with a comment.
  const payroll = await as('payroll', `change-requests/${id}`)
  assert.equal(payroll.changes.find(c => c.field === 'Pay').to.replace(/[^\d.]/g, ''), '89358.02', '10% rounds half up to the cent')
  assert.ok(!payroll.mayDecide, 'payroll waits for HR')
  const hrView = await as('hr', `change-requests/${id}`)
  assert.ok(hrView.mayDecide && hrView.changes.find(c => c.field === 'Pay').withheld)
  await as('hr', 'change.decide', { request: id, state: hrView.state, decision: 'return' }, 400)
  await as('hr', 'change.decide', { request: id, state: hrView.state, decision: 'return', comment: 'Use the 12% band midpoint' })
  detail = await as('managera', `change-requests/${id}`)
  assert.equal(detail.status, 'returned')
  assert.deepEqual(detail.steps.map(step => step.state), ['approved', 'returned', 'not reached'])
  assert.ok((await as('managera', 'work')).items.some(item => item.kind === 'change-request' && item.title === 'Revise returned change request'))
  await as('payroll', 'change.decide', { request: id, state: detail.state, decision: 'approve' }, 409)

  // Editing after any approval restarts the chain; conditions are re-applied to the edited values.
  let edited = await as('managera', 'change.edit', { request: id, state: detail.state, effectiveFrom: effective, reason: 'Promotion to senior specialist', jobTitle: 'Senior specialist', payIncreasePercent: '3' })
  assert.deepEqual(edited.steps.map(step => step.role), ['skip_manager', 'hr'], 'below 5% the payroll step does not apply')
  detail = await as('managera', `change-requests/${id}`)
  edited = await as('managera', 'change.edit', { request: id, state: detail.state, effectiveFrom: effective, reason: 'Promotion to senior specialist', jobTitle: 'Senior specialist', payIncreasePercent: '12', comment: 'Moved to 12%' })
  assert.equal(edited.revision, 3)
  assert.deepEqual(edited.steps.map(step => step.role), ['skip_manager', 'hr', 'payroll'])
  detail = await as('managera', `change-requests/${id}`)
  assert.deepEqual(detail.steps.map(step => step.state), ['waiting', 'not reached', 'not reached'], 'the earlier skip-level approval no longer counts')
  await as('hr', 'change.decide', { request: id, state: detail.state, decision: 'approve' }, 403)
  assert.deepEqual(detail.history.map(e => e.kind), ['submitted', 'approved', 'returned', 'edited', 'edited'])

  // All three approve: exactly one terms version with the approved title and pay, a started mover case, and the payroll queue.
  const before = (await api(`people/${s.employee.person}`)).employment[0].terms.length
  await as('managerb', 'change.decide', { request: id, state: (await as('managerb', `change-requests/${id}`)).state, decision: 'approve' })
  await as('hr', 'change.decide', { request: id, state: (await as('hr', `change-requests/${id}`)).state, decision: 'approve' })
  const final = await as('payroll', 'change.decide', { request: id, state: (await as('payroll', `change-requests/${id}`)).state, decision: 'approve' })
  assert.equal(final.status, 'approved')
  assert.equal((await as('managera', `change-requests/${id}`)).verification.status, 'scheduled')
  assert.equal((await as('managerb', `change-requests/${id}`)).verification, undefined, 'a routed approver cannot verify withheld job values')
  await as('payroll', 'change.decide', { request: id, state: (await as('payroll', `change-requests/${id}`)).state, decision: 'approve' }, 409)
  const terms = (await api(`people/${s.employee.person}`)).employment[0].terms
  assert.equal(terms.length, before + 1)
  const written = terms.filter(t => t.effectiveFrom === effective)
  assert.equal(written.length, 1)
  assert.equal(written[0].jobTitle, 'Senior specialist')
  assert.deepEqual(written[0].pay, { basis: 'salary', amountCents: 9098271, currency: 'AUD' })
  const moverCase = await api(`cases/${final.result.case}`)
  assert.equal(moverCase.status, 'open')
  assert.ok(moverCase.tasks.some(task => task.title === 'Confirm new title with the team'))
  const draft = await as('payroll', 'payroll.draft', { periodStart: day(-1), periodEnd: effective })
  const line = (await as('payroll', `payroll/${draft.id}`)).lines.find(l => l.kind === 'change' && l.name === 'employee')
  assert.ok(line.changes.some(change => change.field === 'Pay' && change.to.includes('90982.71')), 'the approved pay is in the payroll queue')
  await as('payroll', 'payroll.discard', { batch: draft.id })
  const audit = (await api('audit')).filter(event => event.subject === id).map(event => event.action)
  for (const action of ['change.request', 'change.approve', 'change.return', 'change.edit', 'change.execute']) assert.ok(audit.includes(action), `${action} is audited`)

  // A declined request writes nothing; HR declines through the form door.
  const job = await as('managera', 'change.request', { person: s.employee.person, effectiveFrom: day(60), reason: 'Rename role', jobTitle: 'Field lead' })
  assert.equal(job.type, 'job')
  const jobState = (await as('hr', `change-requests/${job.id}`)).state
  const declined = await h.submit('change.decide', s.hr.cookie, { request: job.id, state: jobState, decision: 'decline', comment: 'Not this year' }, `/app/changes/${job.id}`)
  assert.ok(!declined.searchParams.has('error'))
  assert.equal((await as('managera', `change-requests/${job.id}`)).status, 'declined')
  assert.ok(!(await api(`people/${s.employee.person}`)).employment[0].terms.some(t => t.effectiveFrom === day(60)), 'a declined request writes no terms')

  // Pages: the requester's list and form, and the approver's page.
  const list = await (await h.raw('/app/changes', { cookie: s.managera.cookie })).text()
  assert.ok(list.includes('Request a change') && list.includes(`/app/changes/${id}`))
  assert.ok(!(await (await h.raw('/app/changes', { cookie: s.employee.cookie })).text()).includes(`/app/changes/${id}`))
  await browserEvidence(h, s, id, job.id)
  // FLOW-002 substitute: once the named manager's manager loses access, HR approves that step in their place.
  const cover = await as('managera', 'change.request', { person: s.employee.person, effectiveFrom: day(75), reason: 'Schedule change', jobTitle: 'Field lead', payIncreasePercent: '1' })
  assert.equal(cover.steps[0].member, s.managerb.member)
  await as('hr', 'change.decide', { request: cover.id, state: (await as('hr', `change-requests/${cover.id}`)).state, decision: 'approve' }, 403)
  await api('access.end', { person: s.managerb.person })
  assert.equal((await as('hr', 'change.decide', { request: cover.id, state: (await as('hr', `change-requests/${cover.id}`)).state, decision: 'approve' })).step, 1)
  assert.deepEqual((await as('hr', `change-requests/${cover.id}`)).steps.map(step => step.state), ['approved', 'waiting'])

  // Employment type (ct 19 Oct): approval ends the period the day before and opens a new period with the approved terms, in one commit.
  const typeChange = await as('managera', 'change.request', { person: s.employee.person, effectiveFrom: day(90), reason: 'Moving to part time', employmentType: 'part_time' })
  assert.equal(typeChange.type, 'job')
  const typeView = await as('hr', `change-requests/${typeChange.id}`)
  assert.match(typeView.changes.find(c => c.field === 'Employment type').note, new RegExp(`ends on ${day(89)}.*starts on ${day(90)}`))
  const typeDone = await as('hr', 'change.decide', { request: typeChange.id, state: typeView.state, decision: 'approve' })
  const periods = (await api(`people/${s.employee.person}`)).employment
  const ended = periods.find(p => p.id === s.employee.period), started = periods.find(p => p.id === typeDone.result.period)
  assert.equal(ended.endDate, day(89))
  assert.deepEqual([started.startDate, started.employmentType, started.payrollId], [day(90), 'part_time', ended.payrollId])
  assert.deepEqual([started.terms.length, started.terms[0].jobTitle, started.terms[0].pay.amountCents], [1, 'Senior specialist', 9098271], 'the new period carries the approved terms')
  assert.equal((await api(`cases/${typeDone.result.case}`)).status, 'open')
  assert.equal((await as('hr', `change-requests/${typeChange.id}`)).verification, undefined, 'an employment-type-only change has no title or location to verify')
  console.log('FLOW-004 change requests: passed')

  // AGENT-001: cross the effective date using the real employer calendar.
  const west = 'Etc/GMT+12', east = 'Pacific/Kiritimati'
  const setZone = timezone => api('employer.configure', { name: 'Recovery example', timezone, country: 'AU', currency: 'AUD' })
  const effectiveFrom = new Intl.DateTimeFormat('en-CA', { timeZone: east }).format(new Date())
  const destination = (await api('location.create', { name: 'Harbour office', timezone: 'UTC' })).id
  const corrected = (await api('location.create', { name: 'Hills office', timezone: 'UTC' })).id
  const scopedDraft = await api('level.preview', { kind: 'level', name: 'Hills HR', permissions: ['people.manage'], scope: { kind: 'group', dimensions: { location: [corrected] } } })
  const scopedLevel = await api('level.apply', { review: scopedDraft.id })
  const scopedAssignment = await api('level.preview', { kind: 'assignment', member: s.invited.member, levels: [scopedLevel.id] })
  await api('level.apply', { review: scopedAssignment.id })
  s.invited.cookie = await h.signIn('invited@example.com', { requested: true })
  const jobTitle = 'Transfer lead'
  await setZone(west)
  const transfer = await as('managera', 'change.request', { person: s.employee.person, effectiveFrom, reason: 'Office transfer', locationId: destination, jobTitle })
  const transferDoor = `change-requests/${transfer.id}`, transferPage = `/app/changes/${transfer.id}`
  const readTransfer = () => as('hr', transferDoor)
  const pageShows = async status => {
    const response = await h.raw(transferPage, { cookie: s.hr.cookie })
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.match(html, new RegExp(`Willow record verification</h2>.*>${status}</span>`))
    return html
  }
  const followUp = async who => (await as(who, 'work')).items.find(item => item.path === transferPage && item.kind === 'change-verification')
  assert.equal((await readTransfer()).verification, undefined)
  const approval = await as('hr', 'change.decide', { request: transfer.id, state: (await readTransfer()).state, decision: 'approve' })
  const expectedFields = [
    { field: 'Job title', expected: jobTitle, observed: jobTitle },
    { field: 'Location', expected: 'Harbour office', observed: 'Harbour office' },
  ]
  assert.deepEqual((await readTransfer()).verification, { status: 'scheduled', fields: expectedFields })
  await pageShows('Scheduled')
  assert.equal(await followUp('hr'), undefined)

  await setZone(east)
  assert.deepEqual((await readTransfer()).verification, { status: 'verified', fields: expectedFields })
  await pageShows('Verified')
  assert.equal(await followUp('hr'), undefined)
  await api('mover.schedule', { period: approval.result.period, effectiveFrom: day(10), locationId: corrected, reason: 'Separate later transfer' })
  assert.equal((await readTransfer()).verification.status, 'verified', 'a later transfer leaves the approved date intact')

  const replaceTerms = async (terms, locationId) => {
    await api('terms.cancel', { terms, reason: 'Correct transfer record' })
    return api('mover.schedule', { period: approval.result.period, effectiveFrom, locationId, jobTitle, reason: 'Correct transfer record' })
  }
  const replacement = await replaceTerms(approval.result.terms, corrected)
  const divergent = await readTransfer()
  assert.equal(divergent.status, 'approved')
  assert.deepEqual(divergent.verification, {
    status: 'needs_hr_attention',
    fields: [expectedFields[0], { ...expectedFields[1], observed: 'Hills office' }],
  })
  const discrepancyPage = await pageShows('Needs HR attention')
  const recordPath = `/app/people/${s.employee.person}?asOf=${effectiveFrom}`
  assert.ok(discrepancyPage.includes(`href="${recordPath}"`), 'HR can open the dated source record from the discrepancy')
  const record = await h.raw(recordPath, { cookie: s.hr.cookie })
  assert.equal(record.status, 200)
  assert.match(await record.text(), /Hills office/)
  const work = await followUp('hr')
  assert.equal(work?.dueDate, effectiveFrom)
  assert.equal(work?.coverage, 'assigned')
  assert.ok(work?.candidates.some(candidate => candidate.id === s.hr.member))
  const tasks = await h.raw('/app/tasks', { cookie: s.hr.cookie })
  assert.equal(tasks.status, 200)
  assert.ok((await tasks.text()).includes(`href="${transferPage}">Reconcile approved employee change</a>`))
  assert.equal(await followUp('managera'), undefined)
  await as('employee', transferDoor, undefined, 404)
  assert.equal((await followUp('invited'))?.source, work.source, 'Hills HR sees work while the employee is in scope')
  assert.deepEqual((await as('invited', transferDoor)).verification, divergent.verification)
  const restored = await replaceTerms(replacement.terms, destination)
  assert.deepEqual((await readTransfer()).verification, { status: 'verified', fields: expectedFields })
  assert.equal(await followUp('hr'), undefined)
  await api('terms.cancel', { terms: restored.terms, reason: 'Reverse the last correction' })
  assert.equal((await followUp('hr'))?.source, work.source, 'a renewed discrepancy reopens the same HR work')
  assert.equal(await followUp('invited'), undefined, 'Hills HR loses access to the reopened work when the employee leaves scope')
  await as('invited', transferDoor, undefined, 404)
  await setZone('UTC')
  console.log('AGENT-001 approved Willow record verification: passed')
} finally { await h.close() }
