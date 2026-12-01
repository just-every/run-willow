import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { day, fixture } from './regression-fixture.mjs'

const h = await harness({ scheduled: true })
const pagePath = '/app/benefits'

try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Olive Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const { api, join, staff, templates } = await fixture(h, owner)
  const { employee, hr, managera, payroll, ended: departing } = staff
  const other = await join('Upcoming new hire', { workEmail: 'second-hire@example.com', startDate: day(5) })
  const otherMember = await api('access.give', { person: other.person })
  const otherCookie = await h.signIn('second-hire@example.com', { requested: true })
  const benefits = cookie => h.api('benefits', cookie)
  const work = async cookie => (await h.api('work', cookie)).items.filter(item => item.kind.startsWith('benefit-enrollment'))
  const html = async (path, cookie) => {
    const response = await h.raw(path, { cookie })
    assert.equal(response.status, 200, path)
    return response.text()
  }
  const tick = async date => {
    const query = new URLSearchParams({ time: String(Date.parse(date + 'T12:00:00Z')), cron: '*/15 * * * *', format: 'json' })
    const response = await h.raw('/cdn-cgi/local/scheduled?' + query)
    assert.equal(response.status, 200, await response.text())
  }

  const plan = 'Private New Hire Medical Plan'
  const deadline = day(-1)
  const offerInput = { period: employee.period, plan, deadline }
  assert.match(await html('/app', employee.cookie), /href="\/app\/benefits"/)
  assert.match(await html(pagePath, hr.cookie), /action="\/app\/do\/benefits\.offer"/)
  await h.api('benefits.offer', managera.cookie, offerInput, 403)
  await h.api('benefits.offer', payroll.cookie, offerInput, 403)
  await h.api('benefits.offer', hr.cookie, { ...offerInput, deadline: '2026-02-30' }, 400)
  const saved = await h.submit('benefits.offer', hr.cookie, offerInput, pagePath)
  assert.equal(saved.pathname, pagePath)
  assert.equal(saved.searchParams.get('notice'), 'Saved.')
  const [election] = (await benefits(employee.cookie)).offers
  assert.equal(election.status, 'overdue')
  assert.equal(election.deadline, deadline)
  assert.equal(election.mayRespond, true)
  await h.api('benefits.offer', hr.cookie, offerInput, 409)
  const waiver = await h.api('benefits.offer', hr.cookie, { period: other.period, plan: 'Second plan', deadline })
  const confirm = { offer: election.id, reference: 'CARRIER-DEMO-419', coverageStart: day(-2) }
  await h.api('benefits.confirm', hr.cookie, confirm, 409)
  await h.api('benefits.respond', managera.cookie, { offer: election.id, choice: 'elect' }, 404)
  await h.api('benefits.respond', otherCookie, { offer: election.id, choice: 'waive' }, 404)
  assert.deepEqual((await benefits(otherCookie)).offers.map(offer => offer.id), [waiver.id])
  assert.match(await html(pagePath, employee.cookie), /action="\/app\/do\/benefits\.respond"/)
  assert.equal((await benefits(hr.cookie)).offers.filter(offer => offer.status === 'overdue').length, 2)

  assert.deepEqual(await work(managera.cookie), [])
  const [employeeWork] = await work(employee.cookie)
  assert.equal(employeeWork.overdue, true)
  assert.equal(employeeWork.owner, employee.member)
  assert.ok((await work(hr.cookie)).every(item => item.owner === hr.member && item.dueDate === deadline))
  await tick(day(0))
  assert.deepEqual((await work(employee.cookie))[0].deliveries, [], 'Reminders wait for approved cadence')
  await api('work.policy', { offsets: '0, 2', quietStart: 0, quietEnd: 0, defaultDays: 1 })
  await api('connections.notices', { enabled: true })
  const messagesBefore = h.businessMail().length
  await tick(day(0))
  await tick(day(0))
  assert.deepEqual((await work(employee.cookie))[0].deliveries.map(delivery => [delivery.step, delivery.recipient, delivery.status]),
    [[0, employee.member, 'accepted']])
  assert.deepEqual((await work(otherCookie))[0].deliveries.map(delivery => [delivery.step, delivery.recipient, delivery.status]),
    [[0, otherMember.id, 'accepted']], 'A new hire with sign-in access can enroll and receive reminders before starting')
  for (const item of await work(hr.cookie)) {
    assert.deepEqual(item.deliveries.map(delivery => [delivery.step, delivery.recipient, delivery.status]),
      [[0, hr.member, 'accepted']])
  }
  const sent = h.businessMail().slice(messagesBefore).filter(message => message.subject === 'Willow: assigned work needs attention')
  for (const who of ['employee@example.com', 'second-hire@example.com', 'hr@example.com']) {
    assert.ok(sent.some(message => message.personalizations.some(group => group.to.some(to => to.email === who))))
  }
  assert.ok(sent.every(message => !JSON.stringify(message).includes(plan)))

  const elected = await h.submit('benefits.respond', employee.cookie, { offer: election.id, choice: 'elect' }, pagePath)
  assert.equal(elected.searchParams.get('notice'), 'Saved.')
  await h.api('benefits.respond', otherCookie, { offer: waiver.id, choice: 'waive' })
  await h.api('benefits.respond', employee.cookie, { offer: election.id, choice: 'waive' }, 409)
  await h.api('benefits.confirm', employee.cookie, confirm, 403)
  await h.api('benefits.confirm', hr.cookie, { ...confirm, offer: waiver.id, coverageStart: day(5) }, 409)
  assert.equal((await benefits(employee.cookie)).offers[0].status, 'pending_confirmation')
  assert.equal((await benefits(employee.cookie)).offers[0].confirmation, null)
  assert.match(await html(pagePath, employee.cookie), /Pending carrier confirmation/)
  assert.equal((await benefits(otherCookie)).offers[0].status, 'waived')
  assert.deepEqual(await work(employee.cookie), [])
  assert.deepEqual(await work(otherCookie), [])
  assert.deepEqual(await work(hr.cookie), [])
  const countReminders = async () => (await api('audit?action=work.reminder')).filter(event => event.subject.startsWith('benefit-enrollment')).length
  assert.equal(await countReminders(), 4)
  await tick(day(2))
  assert.equal(await countReminders(), 4, 'An election and a waiver both stop later reminders')

  assert.match(await html(pagePath, hr.cookie), /action="\/app\/do\/benefits\.confirm"/)
  const recorded = await h.submit('benefits.confirm', hr.cookie, confirm, pagePath)
  assert.equal(recorded.searchParams.get('notice'), 'Saved.')
  await h.api('benefits.confirm', hr.cookie, confirm, 409)
  const confirmed = (await benefits(employee.cookie)).offers[0]
  assert.equal(confirmed.status, 'confirmed')
  assert.equal(confirmed.confirmation.coverageStart, confirm.coverageStart)
  assert.equal(confirmed.confirmation.reference, undefined)
  assert.equal((await benefits(hr.cookie)).offers.find(offer => offer.id === election.id).confirmation.reference, confirm.reference)
  assert.deepEqual((await benefits(managera.cookie)).offers, [])
  assert.deepEqual((await benefits(payroll.cookie)).offers, [])
  for (const path of [pagePath, '/app/tasks', `/api/willow/people/${employee.person}`, `/api/willow/context/${employee.person}`]) {
    const body = await html(path, managera.cookie)
    for (const value of [plan, election.id, confirm.reference]) assert.ok(!body.includes(value), `Manager read private enrollment through ${path}`)
  }
  const historical = await h.api('benefits.offer', hr.cookie, { period: departing.period, plan: 'Historical plan', deadline })
  await h.api('benefits.respond', departing.cookie, { offer: historical.id, choice: 'elect' })
  await api('leaver.start', { period: departing.period, template: templates.leaver, endDate: day(-1), reason: 'Resigned' })
  assert.equal((await benefits(hr.cookie)).offers.find(offer => offer.id === historical.id).mayConfirm, true,
    'HR can record late carrier evidence for coverage within the employment period')
  await h.api('benefits.confirm', hr.cookie, { ...confirm, offer: historical.id, coverageStart: day(0) }, 400)
  await h.api('benefits.confirm', hr.cookie, { ...confirm, offer: historical.id })
  assert.equal((await benefits(hr.cookie)).offers.find(offer => offer.id === historical.id).status, 'confirmed')
  console.log('BENEFITS-001 passed')
} finally {
  await h.close()
}
