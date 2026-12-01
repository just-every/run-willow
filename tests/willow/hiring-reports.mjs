import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { fixture, day } from './regression-fixture.mjs'
import { readZip } from './export-reader.mjs'

// The live hiring actions record their actual time. Use pre-upgrade history to
// exercise a date boundary without backdating a live write or changing the clock.
const old = Date.parse(`${day(-3)}T20:00:00Z`)
const beforeLocalMidnight = Date.parse(`${day(-1)}T01:00:00Z`)
const afterLocalMidnight = Date.parse(`${day(-1)}T12:00:00Z`)
const history = `
INSERT INTO wl_members (id,email,name,status,created_at) VALUES ('historical-reviewer','former-reviewer@example.test','Former reviewer','ended',${old});
INSERT INTO wl_hiring_openings (id,name,stages,created_at) VALUES
 ('rails','Rail engineering','["New","Screen","Interview"]',${old}),
 ('yards','Yard operations','["New","Trial"]',${old});
INSERT INTO wl_hiring_applications (id,opening_id,name,contact_email,source,stage,revision,created_at) VALUES
 ('alex','rails','Alex Reed','alex-private@example.test','Private referral','Interview',3,${old}),
 ('casey','rails','Casey Cole','casey-private@example.test','Private referral','New',1,${old}),
 ('jordan','yards','Jordan Lane','jordan-private@example.test','Private referral','New',1,${old});
INSERT INTO wl_hiring_events (application_id,actor,kind,from_stage,to_stage,at) VALUES
 ('alex','historical-reviewer','created',NULL,'New',${old}),
 ('alex','historical-reviewer','stage','New','Screen',${beforeLocalMidnight}),
 ('alex','historical-reviewer','stage','Screen','Interview',${afterLocalMidnight}),
 ('jordan','historical-reviewer','created',NULL,'New',${old});`

const summary = result => result.openings.map(opening => [opening.name, opening.stages.map(stage => [stage.stage, stage.count, stage.applications.map(application => application.id)])])
const csvRows = text => text.trimEnd().split('\r\n').map(line => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map(cell => cell[1].replaceAll('""', '"')))
const xlsxRows = bytes => {
  const sheet = readZip(bytes).get('xl/worksheets/sheet1.xml').toString()
  return [...sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(row =>
    [...row[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(cell => cell[1]))
}

const h = await harness({ scheduled: true, upgrade: {
  before: '0109_hiring_report_history.sql', sql: history, snapshot: 'SELECT id FROM wl_hiring_applications ORDER BY id',
} })
try {
  await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Olive Owner' } })
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const { api, staff } = await fixture(h, owner)
  await api('employer.configure', { name: 'Rail and Yard', timezone: 'America/Los_Angeles', country: 'US', currency: 'USD' })
  const reader = staff.payroll.cookie
  await api('member.permissions', { member: staff.payroll.member, permissions: ['reports.read'] })
  for (const opening of ['rails', 'yards']) {
    await api('hiring.team', { opening, revision: 1, members: [staff.payroll.member, staff.managerb.member] })
  }

  const index = '/app/reports/custom', name = 'Hiring by opening', historicalDate = day(-2)
  const hiring = await h.raw('/app/hiring', { cookie: owner })
  assert.match(await hiring.text(), /href="\/app\/reports\/custom#hiring-pipeline-report"/)
  const builder = await h.raw(index, { cookie: owner })
  assert.equal(builder.status, 200)
  assert.match(await builder.text(), /id="hiring-pipeline-report"/)
  const saved = await h.submit('report.save', owner, { kind: 'hiring', name, asOf: historicalDate }, `${index}/{id}`)
  const path = saved.pathname, id = path.split('/').at(-1), detail = `custom-reports/${id}`
  assert.match(path, /^\/app\/reports\/custom\/[\w-]+$/)
  assert.ok((await h.api('custom-reports', reader)).some(report => report.id === id && report.definition.asOf === historicalDate))
  const read = async (report = detail, cookie = reader) => (await h.api(report, cookie)).result
  const past = await read()
  assert.equal(past.asOf, historicalDate)
  assert.equal(past.totalApplications, 3)
  assert.equal(past.unknownApplications, 1)
  assert.equal(past.sourceFreshness.recordedThrough, beforeLocalMidnight)
  assert.deepEqual(summary(past), [
    ['Rail engineering', [['New', 0, []], ['Screen', 1, ['alex']], ['Interview', 0, []], [null, 1, ['casey']]]],
    ['Yard operations', [['New', 1, ['jordan']], ['Trial', 0, []]]],
  ])

  const current = await api('report.save', { definition: { kind: 'hiring', name, asOf: 'today' } })
  const currentDetail = `custom-reports/${current.id}`, currentPath = `${index}/${current.id}`
  const initial = await read(currentDetail)
  assert.deepEqual(summary(initial), [
    ['Rail engineering', [['New', 0, []], ['Screen', 0, []], ['Interview', 1, ['alex']], [null, 1, ['casey']]]],
    ['Yard operations', [['New', 1, ['jordan']], ['Trial', 0, []]]],
  ])
  await h.api('hiring.move', reader, { application: 'alex', revision: 3, stage: 'New' })
  await h.api('hiring.move', reader, { application: 'jordan', revision: 1, stage: 'Trial' })
  await api('hiring.close', { application: 'jordan', revision: 2, openingRevision: 2, outcome: 'withdrawn' })
  const later = await h.api('hiring.candidate', reader, { opening: 'rails', name: 'Sam Park', contactEmail: 'sam-private@example.test', source: 'Private referral' })
  const updated = await read(currentDetail)
  assert.deepEqual(updated.openings.map(opening => [opening.name, opening.totalApplications]), [['Rail engineering', 3], ['Yard operations', 1]])
  assert.deepEqual(summary(updated), [
    ['Rail engineering', [['New', 2, ['alex', later.id]], ['Screen', 0, []], ['Interview', 0, []], [null, 1, ['casey']]]],
    ['Yard operations', [['New', 0, []], ['Trial', 1, ['jordan']]]],
  ])
  assert.deepEqual(summary(await read()), summary(past), 'Later applications and moves do not rewrite the saved historical result')

  const files = async (path, expectedCounts, expectedSources, withheld = [], exclusions = []) => {
    const decoded = []
    for (const format of ['csv', 'xlsx']) {
      const response = await h.raw(`${path}.${format}`, { cookie: reader })
      assert.equal(response.status, 200)
      const bytes = Buffer.from(await response.arrayBuffer())
      const rows = format === 'csv' ? csvRows(bytes.toString()) : xlsxRows(bytes)
      const text = JSON.stringify(rows)
      for (const value of ['-private@example.test', 'Private referral', ...withheld]) assert.ok(!text.includes(value), `${format} withholds ${value}`)
      const counts = rows.filter(row => row.length === 4 && row[0] !== 'Opening ID')
      const sources = rows.filter(row => row.length === 6 && row[0] !== 'Opening ID')
      const openingTotals = rows.filter(row => row.length === 3 && row[0] !== 'Opening ID')
      const totals = new Map()
      for (const [name, , count] of expectedCounts) totals.set(name, (totals.get(name) ?? 0) + Number(count))
      assert.deepEqual(openingTotals.map(([, name, count]) => [name, Number(count)]), [...totals])
      assert.deepEqual(rows.filter(([value]) => value.startsWith('Excludes ')).flat(), exclusions)
      assert.deepEqual(counts.map(row => [row[1], row[2], row[3]]), expectedCounts)
      assert.deepEqual(sources.map(row => [row[1], row[2], row[3], row[4], row[5]]), expectedSources)
      decoded.push(rows)
    }
    assert.deepEqual(...decoded, 'CSV and XLSX contain the same report rows')
  }
  const alex = ['Rail engineering', 'New', 'alex', 'Alex Reed', '/app/hiring/applications/alex']
  const sam = ['Rail engineering', 'New', later.id, 'Sam Park', `/app/hiring/applications/${later.id}`]
  const casey = ['Rail engineering', 'Unknown / not recorded', 'casey', 'Casey Cole', '/app/hiring/applications/casey']
  const jordan = ['Yard operations', 'Trial', 'jordan', 'Jordan Lane', '/app/hiring/applications/jordan']
  const railCounts = [['Rail engineering', 'New', '2'], ['Rail engineering', 'Screen', '0'], ['Rail engineering', 'Interview', '0'], ['Rail engineering', 'Unknown / not recorded', '1']]
  await files(currentPath, [...railCounts, ['Yard operations', 'New', '0'], ['Yard operations', 'Trial', '1']], [alex, sam, casey, jordan])
  const before = await h.raw(currentPath, { cookie: reader })
  assert.equal(before.status, 200)
  const beforeHtml = await before.text()
  for (const source of [alex, sam, casey, jordan]) {
    assert.ok(beforeHtml.includes(`href="${source[4]}"`))
    assert.equal((await h.raw(source[4], { cookie: reader })).status, 200)
  }
  await api('report.schedule', { report: current.id, version: current.versionId, firstDate: updated.asOf, cadenceDays: 1, recipients: [staff.payroll.member], enabled: true })
  await api('connections.notices', { enabled: true })

  await api('hiring.team', { opening: 'yards', revision: 2, members: [staff.managerb.member] })
  const revoked = await read(currentDetail)
  assert.equal(revoked.totalApplications, 3)
  assert.deepEqual(summary(revoked), summary(updated).slice(0, 1))
  assert.deepEqual(summary(await read()), summary(past).slice(0, 1), 'Current hiring authority applies to old dates as well')
  assert.deepEqual(summary(await read(currentDetail, owner)), summary(updated), 'Employer-wide HR still reads both openings')
  const after = await h.raw(currentPath, { cookie: reader })
  assert.equal(after.status, 200)
  const afterHtml = await after.text()
  for (const value of ['Yard operations', 'Jordan Lane', jordan[4]]) assert.ok(!afterHtml.includes(value))
  assert.ok(afterHtml.includes(`href="${alex[4]}"`))
  assert.equal((await h.raw(jordan[4], { cookie: reader })).status, 404)
  await h.api('hiring/applications/jordan', reader, undefined, 404)
  await files(currentPath, railCounts, [alex, sam, casey], ['Yard operations', 'Jordan Lane', jordan[4]])

  const tick = await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(`${updated.asOf}T20:00:00Z`)}&cron=${encodeURIComponent('*/15 * * * *')}&format=json`)
  assert.equal(tick.status, 200, await tick.text())
  const messages = h.businessMail().filter(message => message.subject === 'Willow: scheduled report ready')
  assert.equal(messages.length, 1)
  for (const { value } of messages[0].content) {
    assert.ok(value.includes(`${h.origin}${currentPath}`))
    for (const text of [name, 'Yard operations', 'Rail engineering', 'Jordan Lane', 'Alex Reed']) assert.ok(!value.includes(text))
  }

  // The same person applied to both openings on different dates. Only an
  // anonymous exclusion survives in reports covering one of those applications.
  const repeat = await api('hiring.candidate', { opening: 'rails', name: 'Jordan Lane', contactEmail: 'jordan-private@example.test', source: 'Second application' })
  await api('hiring.close', { application: repeat.id, revision: 1, openingRevision: 2, outcome: 'withdrawn' })
  await api('retention.adopt', { version: '2026-10-21' })
  await api('erasure.request', { application: repeat.id, source: 'own_request', receivedOn: updated.asOf })
  const preview = await api(`erasure/preview?application=${repeat.id}`)
  await api('erasure.confirm', { application: repeat.id, digest: preview.digest })
  const ownerCurrent = await read(currentDetail, owner)
  assert.equal(ownerCurrent.excludesErased, 1, 'Two linked applications count as one erased person')
  assert.equal(ownerCurrent.totalApplications, 3)
  assert.equal((await read(detail, owner)).excludesErased, 1)
  assert.equal((await read()).excludesErased, 0, 'Only the now-inaccessible opening had this applicant on the historical date')
  const remaining = await read(currentDetail)
  assert.equal(remaining.excludesErased, 1)
  assert.deepEqual(summary(remaining), summary(revoked))
  const label = 'Excludes 1 erased person.'
  const erasedHtml = await (await h.raw(currentPath, { cookie: reader })).text()
  assert.ok(erasedHtml.includes(label))
  const hidden = ['Yard operations', 'Jordan Lane', jordan[4], repeat.id]
  for (const value of hidden) assert.ok(!erasedHtml.includes(value) && !JSON.stringify(remaining).includes(value))
  await files(currentPath, railCounts, [alex, sam, casey], hidden, [label])
  console.log('PASS REPORT-001 hiring pipeline dates, drill-down, export parity and current hiring-team access')
} finally {
  await h.close()
}
