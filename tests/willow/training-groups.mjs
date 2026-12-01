// LEARN-001: review a group and assign native training through the page and JSON doors.
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { day, fixture, today } from './regression-fixture.mjs'

const h = await harness({ scheduled: true })
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Willow Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const { api, join, staff, templates } = await fixture(h, owner)
  const hr = (path, body, status) => h.api(path, staff.hr.cookie, body, status)
  const location = (await api('location.create', { name: 'Training North', timezone: 'UTC' })).id
  const otherLocation = (await api('location.create', { name: 'Training South', timezone: 'UTC' })).id
  const jobTitle = 'Repair specialist'
  const course = (await hr('training.course', { title: 'Safe equipment handling' })).id
  const move = (staffKey, values) => api('mover.schedule', { period: staff[staffKey].period, effectiveFrom: today, reason: 'Training roster fixture', ...values })
  await move('employee', { jobTitle, locationId: location })
  await move('invited', { jobTitle, locationId: location })
  await move('invited', { locationId: otherLocation, effectiveFrom: day(1) })
  await move('managera', { jobTitle, locationId: otherLocation })
  await move('managerb', { jobTitle: 'Shift supervisor', locationId: location })
  await move('hr', { jobTitle, locationId: location })
  await move('ended', { jobTitle, locationId: location, effectiveFrom: day(-2) })
  await api('leaver.start', { period: staff.ended.period, endDate: day(-1), reason: 'Employment ended', template: templates.leaver })
  await join('future-learner', { jobTitle, locationId: location, startDate: day(1) })

  const levelPreview = await api('level.preview', { kind: 'level', name: 'Learner training view', permissions: [], performanceFields: { self: { trainingAssignments: 'view' } } })
  const level = await api('level.apply', { review: levelPreview.id })
  for (const key of ['employee', 'invited', 'managera', 'managerb']) {
    const review = await api('level.preview', { kind: 'assignment', member: staff[key].member, levels: [level.id] })
    await api('level.apply', { review: review.id })
  }
  staff.invited.cookie = await h.signIn('invited@example.com', { requested: true })
  const fields = { course, dueDate: today, jobTitle, location }
  const view = async cookie => {
    const response = await h.raw('/app/training', { cookie })
    assert.equal(response.status, 200)
    return response.text()
  }
  assert.match(await view(staff.hr.cookie), /action="\/app\/do\/training\.group\.preview"/)
  assert.doesNotMatch(await view(staff.managera.cookie), /action="\/app\/do\/training\.group\.preview"/)
  await h.api('training.group.preview', staff.managera.cookie, fields, 403)

  const destination = await h.submit('training.group.preview', staff.hr.cookie, fields, '/app/training/{id}')
  const reviewId = destination.pathname.split('/').at(-1)
  assert.equal(destination.pathname, `/app/training/${reviewId}`)
  const review = await hr(`training/${reviewId}`)
  assert.equal(review.status, 'ready')
  assert.deepEqual(review.people.map(p => p.id), [staff.employee.person, staff.invited.person])
  assert.equal(review.course, course)
  assert.equal(review.dueDate, today)
  assert.deepEqual((await hr('training')).assignments, [])
  const page = await h.raw(destination.pathname, { cookie: staff.hr.cookie })
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /action="\/app\/do\/training\.group\.assign"/)
  assert.match(html, /<li>employee<\/li><li>invited<\/li>/)
  await h.api(`training/${reviewId}`, staff.managera.cookie, undefined, 403)
  await h.api('training.group.assign', staff.managera.cookie, { review: reviewId }, 403)
  await api('training.group.assign', { review: reviewId }, 404)

  const submit = () => h.submit('training.group.assign', staff.hr.cookie, { review: reviewId }, '/app/training')
  const outcomes = await Promise.all([submit(), submit()])
  assert.equal(outcomes.filter(url => url.searchParams.has('notice')).length, 1)
  assert.equal(outcomes.filter(url => url.searchParams.get('error') === 'training_group_applied').length, 1)
  assert.equal((await hr('training.group.assign', { review: reviewId }, 409)).error, 'training_group_applied')
  assert.equal((await hr(`training/${reviewId}`)).status, 'applied')
  const assignments = (await hr('training')).assignments
  assert.deepEqual(assignments.map(a => [a.person, a.course, a.assignment.dueDate]).sort(), [
    [staff.employee.person, course, today], [staff.invited.person, course, today],
  ].sort())

  await api('work.policy', { offsets: '0', quietStart: 20, quietEnd: 8, defaultDays: 1 })
  await api('connections.notices', { enabled: true })
  const tick = await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(today+'T09:00:00Z')}&cron=${encodeURIComponent('*/15 * * * *')}&format=json`)
  assert.equal(tick.status, 200, await tick.text())
  for (const key of ['employee', 'invited', 'managera', 'managerb']) {
    const work = (await h.api('work', staff[key].cookie)).items.filter(item => item.kind === 'training')
    const assignment = assignments.find(a => a.person === staff[key].person)
    assert.deepEqual(work.map(item => item.source), assignment ? [`training:${assignment.id}`] : [])
    if (assignment) {
      assert.equal(work[0].dueDate, today)
      assert.ok(work[0].deliveries.some(d => d.recipient === staff[key].member && d.status === 'accepted'))
    }
  }

  const empty = await hr('training.group.preview', { ...fields, jobTitle: 'No matching title' })
  assert.equal(empty.status, 'empty')
  await hr('training.group.assign', { review: empty.id }, 409)
  const stale = await hr('training.group.preview', fields)
  await join('added-learner', { jobTitle, locationId: location })
  assert.equal((await hr(`training/${stale.id}`)).status, 'stale')
  assert.equal((await hr('training.group.assign', { review: stale.id }, 409)).error, 'training_group_changed')
  assert.equal((await hr('training')).assignments.length, 2)
  console.log('LEARN-001 group training: PASS')
} finally {
  await h.close()
}
