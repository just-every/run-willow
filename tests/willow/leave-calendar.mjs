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

  const overlap = { startDate: '2026-12-24', endDate: '2026-12-24' }
  await h.api('leave.request', teammate.session, { account: teammate.account, ...overlap, reason: privateReason })
  await h.api('leave.request', outside.session, { account: outside.account, ...overlap, reason: outsideReason })
  const request = await h.api('leave.request', employee.session, { account: employee.account, ...dates, reason: privateReason })
  assert.equal(request.minutes, 56 * 60)

  const calendar = await h.api(`leave-calendar?${query}`, manager.session)
  assert.deepEqual(calendar.holidays, holidays)
  assert.deepEqual(calendar.absences, [
    { name: 'Calendar Employee', ...dates, status: 'pending' },
    { name: teammateName, ...overlap, status: 'pending' },
  ])
  assert.deepEqual((await h.api(`leave-calendar?${query}`, employee.session)).holidays, holidays)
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
}
