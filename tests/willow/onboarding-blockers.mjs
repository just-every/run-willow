// AGENT-003: a reviewed handbook request through the board, signing and scheduler doors.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { file, harness } from './harness.mjs'
import { publishTemplate } from './publish-template.mjs'
import { day, fixture, today } from './regression-fixture.mjs'

const directory = await mkdtemp(join(tmpdir(), 'willow-onboarding-blockers-'))
const reminders = []
const provider = async request => {
  const message = await request.json()
  if (message.subject === 'Willow: assigned work needs attention') reminders.push(message)
  return new Response(null, { status: 202 })
}
let h
try {
  h = await harness({ scheduled: true, persistTo: directory, provider })
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Olive Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const f = await fixture(h, owner), { hr, payroll, employee } = f.staff
  const api = (path, body, status) => h.api(path, owner, body, status)
  const asHR = (path, body, status) => h.api(path, hr.cookie, body, status)
  const tick = async date => {
    const cron = encodeURIComponent('*/15 * * * *')
    const result = await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(date + 'T12:00:00Z')}&cron=${cron}&format=json`)
    assert.equal(result.status, 200, await result.text())
  }

  const folder = await api('company.folder', { name: 'New hire documents', audience: { kind: 'everyone', id: null } })
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const source = await api('company.file', { folder: folder.id, title: 'Handbook', file: file('handbook.pdf', await pdf.save()) })
  const category = await api('category.create', { name: 'Signed handbook', subjectReads: true, managerReads: false })
  const signTemplate = await api('signature.template', {
    source: source.versionId, title: 'Employee handbook', category: category.id, signers: ['employee'],
    fields: [{ signer: 0, kind: 'signature', page: 1, x: 0.1, y: 0.2, width: 0.6, height: 0.08 }],
  })
  const definition = (await api('signature-templates')).find(item => item.id === signTemplate.id)
  await api('signature.template.approve', { template: definition.id, digest: definition.digest, reviewed: true })
  const template = await publishTemplate(h, owner, {
    kind: 'joiner', name: 'Onboarding with a handbook',
    taskTitle: ['Sign handbook', 'Release payroll setup'], taskAssignee: ['hr', 'payroll'], taskDueDays: ['0', '-1'],
    taskRules: [{ signature: { template: definition.id, hr: hr.member, cohortKind: 'named', cohortValue: '' } }, { dependencies: [1] }],
  })
  const email = 'devon@example.com'
  const hire = await f.join('Devon Brooks', { template: template.id, startDate: today, workEmail: email })
  const member = await api('access.give', { person: hire.person })
  const hireCookie = await h.signIn(email, { requested: true })
  const [signing, dependent] = (await asHR(`cases/${hire.case}`)).tasks
  const selection = `select=case:${hire.case}`
  const board = () => asHR(`progress?${selection}`)
  const work = async source => (await asHR('work')).items.find(item => item.source === source)
  const dependentKey = `task:${dependent.id}`, verificationKey = `task:${signing.id}`
  const remindersToHire = () => reminders.filter(message => message.personalizations.some(p => p.to.some(to => to.email === email)))

  const beforeIssue = await board()
  assert.equal(beforeIssue.rows.find(row => row.key === beforeIssue.selected.key).source, verificationKey)
  const review = await asHR('task.signature.preview', { task: signing.id, notify: true })
  assert.equal(review.notify, true)
  assert.equal(remindersToHire().length, 0)
  const issued = await asHR('task.signature.issue', { task: signing.id, review: review.id, digest: review.digest, approved: true })
  const [request] = issued.requests, signingKey = `signature:${request}:0`
  await api('connections.notices', { enabled: true })
  await tick(today)
  assert.equal(remindersToHire().length, 0, 'Email follow-up requires an approved cadence')
  await asHR('work.policy', { offsets: '0, 1', quietStart: 0, quietEnd: 0, defaultDays: 0 })

  const pending = await board()
  const row = pending.rows.find(row => row.key === pending.selected.key)
  assert.equal(row.source, signingKey)
  assert.equal(row.owner.name, 'Devon Brooks')
  assert.equal(pending.selected.status, 'blocked')
  assert.equal(pending.selected.steps.find(step => step.title === dependent.title).state, 'wait')
  const page = await h.raw(`/app/progress?${selection}`, { cookie: hr.cookie })
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.ok(html.includes(`href="/app/signatures/${request}">Devon Brooks</a>`))
  assert.ok(html.includes(`Blocked by ${signing.title}`))
  const unrelated = await h.api(`progress?${selection}`, employee.cookie)
  assert.ok(!unrelated.rows.some(row => row.person.id === hire.person))
  assert.ok(!JSON.stringify(unrelated).includes(request))

  await tick(today)
  assert.deepEqual((await work(signingKey)).deliveries.map(d => [d.step, d.recipient, d.status]), [[0, member.id, 'accepted']])
  assert.equal((await work(dependentKey)).ready, false)
  assert.deepEqual((await work(dependentKey)).deliveries, [])
  assert.deepEqual((await work(verificationKey)).deliveries, [])
  assert.equal(remindersToHire().length, 1)
  assert.ok(!JSON.stringify(remindersToHire()[0]).includes('handbook'), 'The reminder uses a fixed authenticated link')

  const bindings = { ...h.vars }, port = Number(new URL(h.origin).port)
  await h.close()
  h = await harness({ scheduled: true, persistTo: directory, provider, port, bindings })
  await tick(today)
  assert.equal((await work(signingKey)).deliveries.length, 1)
  assert.equal(remindersToHire().length, 1, 'A Worker restart preserves the claim')
  assert.ok((await board()).selected.agent.said.some(sentence => sentence.includes('Devon Brooks')))

  const signature = await h.api(`signature-requests/${request}`, hireCookie)
  const signed = await h.api('signature.prepare', hireCookie, { request, revision: signature.revision, digest: signature.digest, name: 'Devon Brooks' })
  await h.api('signature.act', hireCookie, { request, revision: signature.revision, digest: signature.digest, action: 'sign', consent: true, payload: signed.id })
  assert.equal(await work(signingKey), undefined)
  assert.equal((await work(verificationKey)).ready, true)
  assert.equal((await work(dependentKey)).ready, false)
  await h.api('task.complete', payroll.cookie, { task: dependent.id }, 409)
  assert.equal((await board()).rows.find(item => item.key === row.key).source, verificationKey)
  await asHR('task.signature.verify', { task: signing.id })
  assert.equal((await work(dependentKey)).ready, true)
  const verified = await board()
  assert.equal(verified.rows.find(item => item.key === row.key).source, dependentKey)
  assert.equal(verified.selected.steps.find(step => step.title === dependent.title).state, 'alert')
  await tick(today)
  assert.ok((await work(dependentKey)).deliveries.some(d => d.status === 'accepted'), 'The verified prerequisite makes the dependent eligible for reminders')
  await h.api('task.complete', payroll.cookie, { task: dependent.id })
  await asHR('case.complete', { case: hire.case })
  await tick(day(1))
  assert.equal(remindersToHire().length, 1, 'Closing the case stops the remaining signing cadence')
  assert.ok(!(await board()).rows.some(item => item.key === row.key))
  console.log('AGENT-003: PASS — scoped onboarding board, approved signer outreach, durable restart and verified prerequisite')
} finally {
  await h?.close()
  await rm(directory, { recursive: true, force: true })
}
