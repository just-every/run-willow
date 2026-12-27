// LEAVE-002: holidays and scoped absences through the same doors used by Willow's pages.
import assert from 'node:assert/strict'

export async function leaveCalendarProof(h, cookie, ids) {
  const api = (path, body) => h.api(path, cookie.hana, body)
  const dates = { startDate: '2026-12-22', endDate: '2027-01-02' }
  const query = new URLSearchParams(dates)
  const calendarPage = `/app/leave?${query}`
  const holidays = [{ date: '2026-12-25', name: 'Christmas Day' }, { date: '2027-01-01', name: 'New Year’s Day' }]
  const schedule = await api('schedule.create', { name: 'Eight-hour weekday schedule', mon: '8', tue: '8', wed: '8', thu: '8', fri: '8' })

  async function join(name, key, managerPersonId) {
    const email = `${key}@example.com`
    const { person, period } = await api('joiner.start', { template: ids.joinerTemplate, legalName: name, workEmail: email, startDate: '2026-01-01', employmentType: 'full_time', jobTitle: 'Staff', departmentId: ids.ops, managerPersonId, scheduleId: schedule.id })
    await api('access.give', { person })
    const session = await h.signIn(email, { requested: true })
    const { id: account } = await api('account.open', { period, policy: ids.annual, cutoverDate: '2026-01-01', openingHours: '80', note: 'Reviewed opening balance' })
    await api('account.approve', { account })
    return { person, account, session }
  }

  const manager = await join('Calendar Manager', 'calendar-manager')
  const employee = await join('Calendar Employee', 'calendar-employee', manager.person)
  const teammateName = 'Calendar Teammate', outsideName = 'Calendar Outside'
  const teammate = await join(teammateName, 'calendar-teammate', manager.person)
  // The same department alone cannot expand the manager's calendar access.
  const outside = await join(outsideName, 'calendar-outside', ids.mia)
  const privateReason = 'private-calendar-reason'
  const outsideReason = 'private-outside-calendar-reason'
  const quote = () => h.api(`quote?account=${employee.account}&${query}`, employee.session)
  const initial = await quote()
  assert.equal(initial.minutes, 72 * 60)

  const hrPage = await h.raw(calendarPage, { cookie: cookie.hana })
  assert.equal(hrPage.status, 200)
  assert.match(await hrPage.text(), /action="\/app\/do\/leave\.holiday\.save"/)
  const saved = await h.submit('leave.holiday.save', cookie.hana, holidays[0], calendarPage)
  assert.equal(saved.searchParams.get('notice'), 'Saved.')
  await api('leave.holiday.save', holidays[1])
  await h.api('leave.holiday.save', manager.session, { date: '2026-12-24', name: 'Extra day' }, 403)

  const updated = await quote()
  assert.equal(updated.minutes, 56 * 60)
  assert.equal(updated.afterMinutes, 24 * 60)
  const holidayDays = days => days.filter(day => day.holiday).map(({ date, minutes, holiday }) => [date, minutes, holiday])
  const expectedDays = holidays.map(({ date, name }) => [date, 0, name])
  assert.deepEqual(holidayDays(updated.days), expectedDays)
  const employeeQuote = await h.raw(`${calendarPage}&account=${employee.account}`, { cookie: employee.session })
  assert.equal(employeeQuote.status, 200)
  const quoteHtml = await employeeQuote.text()
  assert.match(quoteHtml, /56\.00 PTO hours/)
  for (const { name } of holidays) assert.ok(quoteHtml.includes(name))

  const overlap = { startDate: '2026-12-24', endDate: '2026-12-24' }
  const teammateRequest = await h.api('leave.request', teammate.session, { account: teammate.account, ...overlap, reason: privateReason })
  await h.api('leave.decide', manager.session, { request: teammateRequest.id, decision: 'approve' })
  await h.api('leave.request', outside.session, { account: outside.account, ...overlap, reason: outsideReason })
  const request = await h.api('leave.request', employee.session, { account: employee.account, ...dates, reason: privateReason })
  assert.equal(request.minutes, 56 * 60)

  const calendar = await h.api(`leave-calendar?${query}`, manager.session)
  assert.deepEqual(calendar.holidays, holidays)
  assert.deepEqual(calendar.absences, [
    { name: 'Calendar Employee', ...dates, status: 'pending' },
    { name: teammateName, ...overlap, status: 'approved' },
  ])
  const hrCalendar = await api(`leave-calendar?${query}`)
  assert.ok(hrCalendar.absences.some(absence => absence.name === outsideName))
  assert.ok(!JSON.stringify(hrCalendar).includes(outsideReason))
  assert.deepEqual((await h.api(`leave-calendar?${query}`, employee.session)).holidays, holidays)
  const reviewDetail = await h.api(`leave/${request.id}`, manager.session)
  assert.deepEqual(reviewDetail.calendar, calendar)
  assert.deepEqual(reviewDetail.coverage, [{ name: teammateName, ...overlap, status: 'approved' }])
  assert.ok(!('reason' in reviewDetail))
  await h.api(`leave-calendar?${query}`, undefined, undefined, 401)
  const review = await h.raw(`/app/leave/${request.id}`, { cookie: manager.session })
  assert.equal(review.status, 200)
  const html = await review.text()
  const calendarStart = html.indexOf('Team leave calendar')
  assert.ok(calendarStart >= 0 && calendarStart < html.indexOf('action="/app/do/leave.decide"'))
  const calendarHtml = html.slice(calendarStart)
  assert.ok(calendarHtml.includes(teammateName))
  for (const { name } of holidays) assert.ok(calendarHtml.includes(name))
  for (const hidden of [privateReason, outsideReason, outsideName]) assert.ok(!html.includes(hidden))

  await h.api('leave.decide', manager.session, { request: request.id, decision: 'approve' })
  const approved = await h.api(`leave/${request.id}`, employee.session)
  assert.equal(approved.status, 'approved')
  assert.equal(approved.minutes, 56 * 60)
  assert.deepEqual(holidayDays(approved.calculation.days), expectedDays)
  assert.deepEqual(approved.ledger.map(entry => [entry.kind, entry.minutes]), [['reservation', -3360], ['release', 3360], ['use', -3360]])
  assert.equal(approved.balanceMinutes, 24 * 60)

  const newHoliday = { date: '2027-01-04', name: 'Company closure' }
  const closure = { startDate: newHoliday.date, endDate: newHoliday.date }
  const closureQuery = new URLSearchParams({ ...closure, account: teammate.account })
  const staleDates = { ...closure, endDate: '2027-01-05' }
  const stale = await h.api('leave.request', teammate.session, { account: teammate.account, ...staleDates })
  await api('leave.holiday.save', newHoliday)
  const zero = await h.api(`quote?${closureQuery}`, teammate.session)
  assert.equal(zero.minutes, 0)
  assert.equal(zero.balanceMinutes, zero.afterMinutes)
  assert.equal(zero.allowed, false)
  assert.deepEqual(holidayDays(zero.days), [[newHoliday.date, 0, newHoliday.name]])
  const zeroPage = await h.raw(`/app/leave?${closureQuery}`, { cookie: teammate.session })
  assert.equal(zeroPage.status, 200)
  const zeroHtml = await zeroPage.text()
  assert.ok(zeroHtml.includes(newHoliday.name))
  assert.doesNotMatch(zeroHtml, /action="\/app\/do\/leave\.request"/)
  const staleReview = await h.raw(`/app/leave/${stale.id}`, { cookie: manager.session })
  assert.equal(staleReview.status, 200)
  const staleHtml = await staleReview.text()
  assert.ok(staleHtml.includes(newHoliday.name))
  assert.doesNotMatch(staleHtml, /name="decision" value="approve"/)
  const refused = await h.api('leave.decide', manager.session, { request: stale.id, decision: 'approve' }, 409)
  assert.equal(refused.error, 'leave_holidays_changed')
  const pending = await h.api(`leave/${stale.id}`, teammate.session)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.holidayDatesChanged, true)
  assert.deepEqual(pending.ledger.map(entry => [entry.kind, entry.minutes]), [['reservation', -960]])
  const requesterPage = await h.raw(`/app/leave/${stale.id}`, { cookie: teammate.session })
  const requesterHtml = await requesterPage.text()
  assert.match(requesterHtml, /holiday dates have changed/)
  assert.match(requesterHtml, /action="\/app\/do\/leave\.withdraw"/)
  await h.submit('leave.withdraw', teammate.session, { request: stale.id }, `/app/leave/${stale.id}`)
  await h.api('leave.withdraw', teammate.session, { request: stale.id }, 409)
  const withdrawn = await h.api(`leave/${stale.id}`, teammate.session)
  assert.deepEqual(withdrawn.ledger.map(entry => [entry.kind, entry.minutes]), [['reservation', -960], ['release', 960]])
  const empty = await h.api('leave.request', teammate.session, { account: teammate.account, ...closure }, 409)
  assert.equal(empty.error, 'no_scheduled_hours')
  const replacement = await h.api('leave.request', teammate.session, { account: teammate.account, ...staleDates })
  assert.equal(replacement.minutes, 480)
  await h.api('leave.decide', manager.session, { request: replacement.id, decision: 'approve' })
  await api('leave.holiday.remove', { date: newHoliday.date })
  const result = await h.api(`leave/${replacement.id}`, teammate.session)
  assert.deepEqual(holidayDays(result.calculation.days), [[newHoliday.date, 0, newHoliday.name]])
  assert.deepEqual(result.ledger.map(entry => [entry.kind, entry.minutes]), [['reservation', -480], ['release', 480], ['use', -480]])
  const laterCalendar = await h.api(`leave-calendar?${new URLSearchParams(closure)}`, manager.session)
  assert.deepEqual(laterCalendar.holidays, [])
  assert.deepEqual(laterCalendar.absences, [{ name: teammateName, ...staleDates, status: 'approved' }])

  // Friday desk cover. The teammate leaves just as the first booking ends.
  const friday = { startDate: '2027-01-08', endDate: '2027-01-08' }
  const slot = (startTime, endTime) => ({ ...friday, workdayStart: '09:00', startTime, endTime })
  const desk = { account: employee.account, ...slot('10:00', '12:00') }
  const afterWork = await h.api('leave.request', employee.session, { ...desk, endTime: '17:01' }, 400)
  assert.equal(afterWork.error, 'leave_outside_workday')
  const closed = new URLSearchParams({ ...desk, startDate: holidays[0].date, endDate: holidays[0].date })
  const holidayQuote = await h.api(`quote?${closed}`, employee.session)
  assert.equal(holidayQuote.minutes, 0)
  assert.equal(holidayQuote.allowed, false)
  const lunch = await h.api('leave.request', teammate.session, { account: teammate.account, ...slot('12:00', '13:00') })
  await h.api('leave.decide', manager.session, { request: lunch.id, decision: 'approve' })
  const preview = await h.api(`quote?${new URLSearchParams(desk)}`, employee.session)
  assert.equal(preview.minutes, 120)
  assert.equal(preview.afterMinutes, approved.balanceMinutes - 120)
  assert.deepEqual(preview.coverage, [])
  const page = await h.raw(`/app/leave?${new URLSearchParams(desk)}`, { cookie: employee.session })
  const previewHtml = await page.text()
  assert.ok(previewHtml.includes('09:00–17:00') && previewHtml.includes('10:00–12:00'))
  for (const field of ['workdayStart', 'startTime', 'endTime']) {
    assert.ok(previewHtml.includes(`type="hidden" name="${field}" value="${desk[field]}"`))
  }
  const booked = await h.submit('leave.request', employee.session, desk, '/app/leave/{id}')
  const first = booked.pathname.split('/').at(-1)
  const pendingReview = await h.api(`leave/${first}`, manager.session)
  assert.equal(pendingReview.minutes, 120)
  assert.deepEqual(pendingReview.coverage, [])
  assert.deepEqual(pendingReview.calendar.absences.map(item => [item.startTime, item.endTime, item.status]),
    [['10:00', '12:00', 'pending'], ['12:00', '13:00', 'approved']])
  await h.api('leave.decide', manager.session, { request: first, decision: 'approve' })

  // An adjacent booking is allowed, but even one shared minute blocks a correction.
  const next = await h.api('leave.request', employee.session, { account: employee.account, ...slot('13:30', '14:00') })
  const correction = { request: first, ...slot('11:30', '13:30'), note: 'Workshop rescheduled' }
  const collision = await h.api('leave.correct', manager.session, { ...correction, endTime: '13:31' }, 409)
  assert.equal(collision.error, 'overlaps_existing_leave')
  const moved = await h.api('leave.correct', manager.session, correction)
  assert.equal(moved.minutes, 120)
  await h.api('leave.withdraw', employee.session, { request: next.id })
  const movedPage = await h.raw(`/app/leave/${moved.id}`, { cookie: manager.session })
  assert.ok((await movedPage.text()).includes('Overlap 12:00–13:00'))

  const shortened = await h.submit('leave.correct', manager.session,
    { request: moved.id, ...slot('11:30', '12:45'), note: 'Early return' }, '/app/leave/{id}')
  const remaining = await h.api(`leave/${shortened.pathname.split('/').at(-1)}`, employee.session)
  assert.equal(remaining.minutes, 75)
  assert.equal(remaining.balanceMinutes, approved.balanceMinutes - 75)
  assert.deepEqual(remaining.ledger.map(entry => [entry.kind, entry.minutes]), [['use', -75]])
  const superseded = await h.api(`leave/${moved.id}`, employee.session)
  assert.equal(superseded.status, 'cancelled')
  assert.deepEqual(superseded.coverage, [])
  assert.deepEqual(superseded.ledger.map(entry => entry.minutes), [-120, 120])
  const reopened = await h.api(`leave-calendar?${new URLSearchParams(friday)}`, manager.session)
  assert.deepEqual(reopened.absences, [
    { name: 'Calendar Employee', ...friday, startTime: '11:30', endTime: '12:45', status: 'approved' },
    { name: teammateName, ...friday, startTime: '12:00', endTime: '13:00', status: 'approved' },
  ])
  const finalPage = await h.raw(shortened.pathname, { cookie: employee.session })
  assert.ok((await finalPage.text()).includes('Overlap 12:00–12:45'))
}
