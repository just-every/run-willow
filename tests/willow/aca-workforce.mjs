// BENEFITS-003: a year of employer-reported hours through Willow's native report and action doors.
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { publishTemplate } from './publish-template.mjs'
import { readZip } from './export-reader.mjs'
import { today } from './regression-fixture.mjs'

const h = await harness()
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Olive Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const api = (path, body, status) => h.api(path, owner, body, status)
  await api('employer.configure', { name: 'Juniper Field Services', timezone: 'UTC', country: 'US', currency: 'USD' })
  const template = await publishTemplate(h, owner, {
    kind: 'joiner', name: 'New starter', taskTitle: ['Review starter record'], taskAssignee: ['hr'], taskDueDays: ['0'],
  })
  const year = Number(today.slice(0, 4)) - 1
  const months = Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`)
  const join = (name, employmentType, startDate) => api('joiner.start', {
    template: template.id, legalName: name, workEmail: `${name.toLowerCase().replace(' ', '.')}@example.com`,
    startDate, employmentType, jobTitle: 'Field services', phone: 'PRIVATE-ACA-FIXTURE',
  })
  const createStaff = async (name, type, permissions) => {
    const employee = await join(name, type, `${year}-01-01`)
    const member = await api('access.give', { person: employee.person })
    const email = `${name.toLowerCase().replace(' ', '.')}@example.com`
    const invited = await h.signIn(email, { requested: true })
    await api('member.permissions', { member: member.id, permissions })
    const cookie = permissions.includes('people.manage') ? await h.signIn(email) : invited
    return { ...employee, member: member.id, cookie }
  }
  const full = await createStaff('Hana Reed', 'full_time', ['people.manage', 'reports.read'])
  const part = await createStaff('Paz Okoro', 'part_time', ['pay.read', 'payroll.handoff'])
  const variable = await createStaff('Iva Li', 'casual', ['it.tasks'])
  const id = 'builtin-aca-workforce', path = `/app/reports/library/${id}`
  const at = (month, suffix = '') => `${path}${suffix}?month=${month}`
  const report = (month, cookie = full.cookie, status = 200) => h.api(`builtin-reports/${id}?month=${month}`, cookie, undefined, status)
  const write = (person, month, hours, revision, cookie = full.cookie, status = 200) =>
    h.api('aca.hours', cookie, { person, month, hours, sourceReference: `Register ${month}`, revision }, status)
  const missing = months[5]
  const library = await h.raw('/app/reports/library', { cookie: full.cookie })
  assert.equal(library.status, 200)
  assert.ok((await library.text()).includes(path), 'HR can discover the report in the library')
  for (const employee of [part, variable]) {
    await report(missing, employee.cookie, 403)
    await write(full.person, missing, '130', undefined, employee.cookie, 403)
    for (const suffix of ['', '.csv', '.xlsx']) assert.equal((await h.raw(at(missing, suffix), { cookie: employee.cookie })).status, 403)
  }
  await api('member.permissions', { member: variable.member, permissions: ['reports.read'] })
  assert.ok(!(await h.api('builtin-reports', variable.cookie)).some(item => item.id === id))
  await report(missing, variable.cookie, 403)
  await h.api(`builtin-reports/${id}?month=${year}-13`, full.cookie, undefined, 400)
  assert.equal((await write(part.person, missing, '-1', undefined, full.cookie, 400)).error, 'invalid_aca_hours')
  assert.equal((await write(part.person, today.slice(0, 7), '30', undefined, full.cookie, 400)).error, 'aca_month_open')
  assert.equal((await write(part.person, `${year - 1}-12`, '30', undefined, full.cookie, 404)).error, 'aca_person_not_employed')

  for (const [index, month] of months.entries()) {
    await write(full.person, month, '130')
    await write(part.person, month, index === 0 ? '0' : '60')
    if (month !== missing) await write(variable.person, month, index % 2 === 0 ? '129:59' : '130')
  }
  const lastYear = await report(missing)
  assert.deepEqual(lastYear.aca.months.map(row => row.month), months)
  for (const [index, row] of lastYear.aca.months.entries()) {
    const expected = row.month === missing ? ['incomplete', null, null, null, 1]
      : index === 0 ? ['complete', 1, 1, 2, 0]
      : index % 2 === 0 ? ['complete', 1, 1.5, 2.5, 0] : ['complete', 2, 0.5, 2.5, 0]
    assert.deepEqual([row.status, row.fullTime, row.fullTimeEquivalents, row.workforce, row.missingHours], expected, row.month)
  }
  const source = (result, employee) => result.rows.find(row => row.personId === employee.person)
  assert.equal(source(lastYear, variable).measures.hoursOfServiceMinutes, null)
  assert.equal(source(lastYear, variable).cells.classification, 'Missing hours')
  const incompletePage = await h.raw(at(missing), { cookie: full.cookie })
  assert.equal(incompletePage.status, 200)
  const incompleteHtml = await incompletePage.text()
  assert.ok(incompleteHtml.includes('Missing hours') && incompleteHtml.includes('Record hours for Iva Li'))
  const jan = await report(months[0])
  assert.deepEqual(source(jan, part).measures, { hoursOfServiceMinutes: 0, fteMinutes: 0 })
  assert.deepEqual(source(jan, variable).measures, { hoursOfServiceMinutes: 7799, fteMinutes: 7200 })
  assert.equal(source(jan, variable).cells.sourceReference, `Register ${months[0]}`)
  assert.equal((await h.raw(source(jan, variable).source, { cookie: full.cookie })).status, 200)
  assert.ok(!JSON.stringify(jan).includes('PRIVATE-ACA-FIXTURE'))

  const correction = await write(full.person, missing, '131', source(lastYear, full).acaRevision)
  await write(full.person, missing, '132', source(lastYear, full).acaRevision, full.cookie, 409)
  const partial = await report(missing)
  assert.deepEqual(partial.aca.months.find(row => row.month === missing), lastYear.aca.months.find(row => row.month === missing))
  assert.equal(source(partial, full).acaRevision, correction.revision)

  const submitted = await h.submit('aca.hours', full.cookie, {
    person: variable.person, month: missing, hours: '95', sourceReference: 'Recovered time register',
  }, at(missing))
  assert.ok(submitted.searchParams.has('notice'))
  const opened = await h.raw(submitted.pathname + submitted.search, { cookie: full.cookie })
  assert.equal(opened.status, 200)
  const html = await opened.text()
  assert.ok(html.includes('Recovered time register') && html.includes('Correct hours for Iva Li'))
  const complete = await report(missing)
  assert.deepEqual(complete.aca.months.find(row => row.month === missing), {
    month: missing, status: 'complete', fullTime: 1, fullTimeEquivalents: 1.29, workforce: 2.29, missingHours: 0, excludesErased: 0,
  })
  assert.equal(complete.sourceFreshness.recordedThrough, Date.parse(source(complete, variable).cells.recordedAt))
  for (const format of ['csv', 'xlsx']) {
    const response = await h.raw(at(missing, '.' + format), { cookie: full.cookie })
    assert.equal(response.status, 200)
    const bytes = Buffer.from(await response.arrayBuffer())
    const data = format === 'csv' ? bytes.toString() : readZip(bytes).get('xl/worksheets/sheet1.xml').toString()
    for (const value of ['2.29', 'Recovered time register', '95.00']) assert.ok(data.includes(value), format)
    assert.ok(!data.includes('PRIVATE-ACA-FIXTURE'))
  }

  const currentMonth = today.slice(0, 7)
  const current = await report(currentMonth)
  assert.equal(current.aca.months.find(row => row.month === currentMonth).status, 'open')
  assert.deepEqual(current.rows, [])
  console.log('BENEFITS-003 monthly ACA counts: PASS')
} finally {
  await h.close()
}
