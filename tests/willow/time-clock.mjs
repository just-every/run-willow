import assert from 'node:assert/strict'
import { setTimeout } from 'node:timers/promises'

export async function timeClockProof(h, cookie, ids, startDate) {
  const managerPerson = await h.api('joiner.start', cookie.owner, {
    template: ids.joinerTemplate, legalName: 'Robin Shift Manager', workEmail: 'robin-clock@example.com',
    startDate, employmentType: 'full_time', jobTitle: 'Shift manager',
  })
  const worker = await h.api('joiner.start', cookie.owner, {
    template: ids.joinerTemplate, legalName: 'Toni Hourly', workEmail: 'toni-clock@example.com',
    startDate, employmentType: 'part_time', jobTitle: 'Shift associate',
    managerPersonId: managerPerson.person, payBasis: 'hourly', payAmount: '25.00',
  })
  await h.api('access.give', cookie.owner, { person: worker.person })
  const employee = await h.signIn('toni-clock@example.com', { requested: true })
  const clockPage = '/app/time'
  const page = async (path, member, status = 200) => {
    const response = await h.raw(path, { cookie: member })
    assert.equal(response.status, status)
    return response.text()
  }
  const submit = async (action, member, fields, destination) => {
    const result = await h.submit(action, member, fields, destination)
    assert.equal(result.pathname, destination)
    assert.equal(result.searchParams.get('error'), null)
  }
  await h.api('time.punch', cookie.sam, { kind: 'clock-in' }, 403)
  assert.match(await page(clockPage, employee), /<button[^>]*>Clock in<\/button>/)
  await submit('time.punch', employee, { kind: 'clock-in' }, clockPage)
  const clock = (await h.api('time', employee)).clock
  const sheet = clock.sheet
  const detail = `time/sheets/${sheet}`
  const sheetPage = `/app/${detail}`
  const read = (member = employee) => h.api(detail, member)
  const fields = async () => ({ sheet, revision: (await read()).revision })
  const punch = async (kind, status = 200) => h.api('time.punch', employee, { ...await fields(), kind }, status)

  assert.equal((await h.api('time.punch', employee, { kind: 'clock-in' }, 409)).error, 'shift_already_open')
  assert.equal((await h.api('time.submit', employee, await fields(), 409)).error, 'close_shift_first')
  await submit('time.punch', employee, { ...await fields(), kind: 'start-break' }, clockPage)
  assert.match(await page(clockPage, employee), /<button[^>]*>End break<\/button>/)
  assert.equal((await punch('clock-out', 409)).error, 'break_already_open')
  await setTimeout(200)
  await punch('end-break')
  await submit('time.punch', employee, { ...await fields(), kind: 'clock-out' }, clockPage)
  assert.equal((await h.api('time', employee)).clock, null)

  const draft = await read()
  const [shift] = draft.shifts
  const [interval] = shift.breaks
  const gross = shift.clockOut - shift.clockIn
  const rest = interval.end - interval.start
  assert.ok(rest > 0)
  assert.equal(draft.workedMs, gross - rest)
  assert.equal(draft.maySubmit, false)
  assert.equal((await h.api('time.submit', employee, { ...await fields(), finalShift: true }, 409)).error, 'timesheet_manager_required')
  assert.deepEqual(await read(), draft)
  await h.api('access.give', cookie.owner, { person: managerPerson.person })
  const manager = await h.signIn('robin-clock@example.com', { requested: true })
  await h.api(detail, manager, undefined, 404)
  assert.match(await page(sheetPage, employee), /<button[^>]*>Submit to manager<\/button>/)
  if ((await read()).needsFinalShiftConfirmation) {
    assert.equal((await h.api('time.submit', employee, await fields(), 409)).error, 'timesheet_final_shift_required')
    assert.equal((await read()).status, 'draft')
  }
  await submit('time.submit', employee, { ...await fields(), finalShift: 'yes' }, sheetPage)

  const submitted = await read(manager)
  assert.equal(submitted.status, 'submitted')
  assert.equal(submitted.workedMs, gross - rest)
  assert.ok((await h.api('time', manager)).team.some(item => item.id === sheet))
  assert.ok(!(await h.api('time', cookie.mia)).team.some(item => item.id === sheet))
  await page(sheetPage, cookie.mia, 404)
  await h.api('time.approve', cookie.mia, await fields(), 404)
  await h.api('time.approve', employee, await fields(), 404)
  assert.match(await page(sheetPage, manager), /<button[^>]*>Approve timesheet<\/button>/)
  await submit('time.approve', manager, await fields(), sheetPage)

  const approved = await read()
  assert.equal(approved.status, 'approved')
  assert.equal(approved.workedMs, gross - rest)
  const refused = await h.api('time.correct', employee, {
    sheet, revision: approved.revision, shift: 0, punch: 'clock-in', minutes: -1,
  }, 409)
  assert.equal(refused.error, 'timesheet_locked')
  assert.deepEqual(await read(), approved)
  assert.match(await page(sheetPage, employee), /<h2>Approved total<\/h2>/)
  return sheet
}
