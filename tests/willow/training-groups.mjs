// LEARN-001: review a group and assign native training through the page and JSON doors.
import assert from 'node:assert/strict'
import { file, harness } from './harness.mjs'
import { imports } from './import-transport.mjs'
import { day, fixture, today } from './regression-fixture.mjs'

const h = await harness({ scheduled: true })
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Willow Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const { api, join, schedule, staff, templates } = await fixture(h, owner)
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

  // Native editing caps new job titles, but move-in preserves the source title.
  const importedTitle = 'Senior repair specialist for community-operated heating, ventilation, air conditioning, refrigeration and electrical equipment'
  const transfer = imports(h, owner)
  const importInput = { schedule, employees: file('employees.csv', [
    'id,firstName,lastName,hireDate,jobTitle,location',
    `101,Imported,Learner,${day(-30)},"${importedTitle}",Imported training site`,
  ].join('\n')) }
  const imported = await transfer.plan(importInput)
  await transfer.apply(imported)
  const importedPerson = (await api('people')).find(person => person.name === 'Imported Learner')
  assert.ok(importedPerson)
  assert.ok((await view(staff.hr.cookie)).includes(importedTitle))
  const importedFields = { ...fields, jobTitle: importedTitle, location: importedPerson.location.id }
  const importedDestination = await h.submit('training.group.preview', staff.hr.cookie, importedFields, '/app/training/{id}')
  assert.equal(importedDestination.searchParams.get('error'), null)
  const importedReview = await hr(importedDestination.pathname.slice('/app/'.length))
  assert.equal(importedReview.jobTitle, importedTitle)
  assert.deepEqual(importedReview.people.map(person => person.id), [importedPerson.id])
  await transfer.undo(imported)
  await api(`people/${importedPerson.id}`, undefined, 404)
  await hr(`training/${importedReview.id}`, undefined, 404)

  const repeatedImport = await transfer.plan(importInput)
  await transfer.apply(repeatedImport)
  const repeatedReview = await hr('training.group.preview', importedFields)
  await hr('training.group.assign', { review: repeatedReview.id })
  const refusedUndo = await transfer.request('undo', { planId: repeatedImport.planId }, 409)
  assert.equal(refusedUndo.error, 'undo_blocked')
  assert.ok(refusedUndo.details.blockers.some(blocker => blocker.kind === 'person' && blocker.target === importedPerson.id))
  assert.ok((await hr('training')).assignments.some(row => row.person === importedPerson.id && row.course === course))
  console.log('LEARN-001 group training: PASS')
} finally {
  await h.close()
}
