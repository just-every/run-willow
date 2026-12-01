// BENEFITS-001: life events from the employee portal through HR and the carrier receipt.
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { day, fixture, today } from './regression-fixture.mjs'

const h = await harness()
try {
  await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Owner' } })
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const { staff, api, templates } = await fixture(h, owner)
  const employee = staff.employee.cookie, hr = staff.hr.cookie
  const manager = staff.managera.cookie, payroll = staff.payroll.cookie
  const as = (cookie, action, body, status) => h.api(action, cookie, body, status)
  const file = (filename, text) => ({ filename, base64: Buffer.from(text).toString('base64') })
  const coverage = {
    dependentName: 'PRIVATE-BENEFIT Child', dependentBirthDate: today,
    carrier: 'Example Carrier', plan: 'Family PPO', effectiveDate: day(7),
  }
  const birth = { eventType: 'birth', eventDate: today, ...coverage }
  const evidence = 'PRIVATE-BENEFIT evidence <script>inert</script>'
  const evidenceFile = file('private-birth.txt', evidence)
  const html = async (path, cookie, status = 200) => {
    const response = await h.raw(path, { cookie })
    assert.equal(response.status, status, path)
    return response.text()
  }
  const review = (cookie, change, decision, status) =>
    as(cookie, 'self.decide', { change, decision, comment: 'Reviewed election' }, status)

  assert.match(await html('/app', employee), /href="\/app\/benefits"/)
  assert.match(await html('/app/benefits', employee), /action="\/app\/do\/benefits\.request"/)
  await as(employee, 'benefits.request', { ...birth, file: evidenceFile, person: staff.managera.person }, 400)
  await as(employee, 'benefits.request', { ...birth, eventDate: day(1), file: evidenceFile }, 400)
  await as(employee, 'benefits.request', { ...birth, effectiveDate: day(-1), file: evidenceFile }, 400)
  await as(employee, 'benefits.request', birth, 400)
  await as(employee, 'benefits.request', { ...birth, file: { ...evidenceFile, base64: 'A' } }, 400)
  assert.deepEqual(await as(employee, 'benefits'), [])

  const submitted = await h.submit('benefits.request', employee, {
    ...birth, file: new File([evidence], evidenceFile.filename, { type: 'text/html' }),
  }, '/app/benefits/{id}')
  assert.match(submitted.pathname, /^\/app\/benefits\/[\w-]+$/)
  const id = submitted.pathname.split('/').at(-1), path = submitted.pathname
  const read = (cookie = employee, status = 200) => as(cookie, `benefits/${id}`, undefined, status)
  const pending = await read()
  assert.equal(pending.personId, staff.employee.person)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.effectiveDate, coverage.effectiveDate)
  assert.equal(pending.confirmationReference, null)
  assert.deepEqual(pending.files, [{ kind: 'evidence', filename: evidenceFile.filename, size: Buffer.byteLength(evidence) }])
  assert.ok((await as(hr, 'self-changes')).some(change => change.id === id && change.status === 'pending'))
  assert.ok((await as(hr, 'work')).items.some(item => item.source === `self-change:${id}` && item.path === path))
  assert.match(await html(path, hr), /action="\/app\/do\/self\.decide"/)
  assert.match(await html(path, employee), /Pending HR review/)
  await as(employee, 'benefits.request', { ...birth, file: evidenceFile }, 409)

  for (const cookie of [manager, payroll, staff.managerb.cookie]) {
    assert.deepEqual(await as(cookie, 'benefits'), [])
    await read(cookie, 404)
    await as(cookie, `self-changes/${id}`, undefined, 404)
    assert.ok(!(await as(cookie, 'work')).items.some(item => item.source.endsWith(id)))
    for (const privatePath of [path, `${path}?file=evidence`, `/app/self-changes/${id}`]) {
      assert.doesNotMatch(await html(privatePath, cookie, 404), /PRIVATE-BENEFIT|private-birth/)
    }
    await review(cookie, id, 'approve', 404)
  }
  assert.equal((await h.raw(`${path}?file=evidence`)).status, 303)
  assert.equal((await h.raw(`/api/willow/benefits/${id}`)).status, 401)
  for (const cookie of [employee, hr]) {
    const download = await h.raw(`${path}?file=evidence`, { cookie })
    assert.equal(download.status, 200)
    assert.match(download.headers.get('content-disposition'), /^attachment;/)
    assert.equal(download.headers.get('cache-control'), 'private, no-store')
    assert.equal(download.headers.get('content-type'), 'application/octet-stream')
    assert.equal(await download.text(), evidence)
  }

  const confirmation = {
    change: id, ...coverage, reference: 'Carrier receipt 172',
    file: file('private-receipt.txt', 'The carrier matched this dependent coverage election.'),
  }
  await as(hr, 'benefits.confirm', confirmation, 409)
  await review(employee, id, 'approve', 403)
  await h.submit('self.decide', hr, { change: id, decision: 'approve', comment: 'Evidence reviewed' }, path)
  const recorded = await read()
  assert.equal(recorded.outcome, 'approved')
  assert.equal(recorded.status, 'recorded_unconfirmed')
  assert.equal(recorded.effectiveDate, coverage.effectiveDate)
  assert.equal(recorded.confirmedAt, null)
  assert.match(await html(path, employee), /Recorded, not confirmed/)
  assert.doesNotMatch(await html(path, employee), /action="\/app\/do\/benefits\.confirm"/)
  assert.match(await html(path, hr), /action="\/app\/do\/benefits\.confirm"/)
  const followup = (await as(hr, 'work')).items.find(item => item.source === `benefits-confirmation:${id}`)
  assert.equal(followup.path, path)
  assert.ok(followup.candidates.some(candidate => candidate.id === staff.hr.member))
  assert.ok(!followup.candidates.some(candidate => candidate.id === staff.employee.member))
  assert.ok(!(await as(payroll, 'self-exceptions')).some(change => change.id === id))
  await as(payroll, 'self.reconcile', { change: id, reference: 'Payroll handoff' }, 404)
  await as(employee, 'benefits.confirm', confirmation, 403)
  await as(manager, 'benefits.confirm', confirmation, 404)
  for (const wrong of [{ dependentName: 'Different child' }, { dependentBirthDate: day(-1) }, { carrier: 'Other carrier' }, { plan: 'Other plan' }, { effectiveDate: day(8) }]) {
    assert.equal((await as(hr, 'benefits.confirm', { ...confirmation, ...wrong }, 409)).error, 'carrier_confirmation_mismatch')
  }
  assert.equal((await read()).status, 'recorded_unconfirmed')
  assert.equal((await h.raw(`${path}?file=confirmation`, { cookie: hr })).status, 404)
  assert.ok((await as(hr, 'work')).items.some(item => item.source === `benefits-confirmation:${id}`))

  const { file: confirmationFile, ...receiptFields } = confirmation
  await h.submit('benefits.confirm', hr, {
    ...receiptFields,
    file: new File([Buffer.from(confirmationFile.base64, 'base64')], confirmationFile.filename),
  }, path)
  const confirmed = await read()
  assert.equal(confirmed.status, 'carrier_confirmed')
  assert.equal(confirmed.effectiveDate, coverage.effectiveDate)
  assert.equal(confirmed.confirmationReference, confirmation.reference)
  assert.ok(confirmed.confirmedAt)
  assert.match(await html(path, employee), /Carrier confirmed/)
  assert.equal(await html(`${path}?file=confirmation`, employee), Buffer.from(confirmationFile.base64, 'base64').toString())
  await html(`${path}?file=confirmation`, manager, 404)
  assert.ok(!(await as(hr, 'work')).items.some(item => item.source === `benefits-confirmation:${id}`))
  await as(hr, 'benefits.confirm', confirmation, 409)
  await review(hr, id, 'approve', 409)

  const marriage = {
    ...birth, eventType: 'marriage', eventDate: day(-2),
    dependentName: 'PRIVATE-BENEFIT Spouse', dependentBirthDate: '1990-04-01',
    file: file('private-marriage.txt', 'PRIVATE-BENEFIT marriage evidence'),
  }
  const spouse = await as(employee, 'benefits.request', marriage)
  await review(hr, spouse.id, 'reject')
  assert.equal((await as(employee, `benefits/${spouse.id}`)).status, 'rejected')
  await as(hr, 'benefits.confirm', { ...confirmation, change: spouse.id }, 409)
  const corrected = await as(employee, 'benefits.request', marriage)
  await review(hr, corrected.id, 'approve')
  const spouseReceipt = {
    ...confirmation, change: corrected.id, dependentName: marriage.dependentName, dependentBirthDate: marriage.dependentBirthDate,
  }
  const races = await Promise.all(['Receipt A', 'Receipt B'].map(reference =>
    h.raw('/api/willow/benefits.confirm', { cookie: hr, body: { ...spouseReceipt, reference } })))
  assert.deepEqual(races.map(response => response.status).sort(), [200, 409])
  const spouseConfirmed = await as(employee, `benefits/${corrected.id}`)
  assert.equal(spouseConfirmed.status, 'carrier_confirmed')
  assert.equal(spouseConfirmed.files.filter(attachment => attachment.kind === 'confirmation').length, 1)

  const retention = await as(owner, `erasure/preview?person=${staff.employee.person}`)
  assert.equal(retention.items.find(item => item.id === 'benefit_files').rows, 5)
  assert.equal(retention.items.find(item => item.id === 'benefit_events').rows, 3)
  assert.ok(!retention.blockers.some(blocker => blocker.kind === 'pending_carrier_confirmation'))

  // Removing HR authority immediately closes evidence access in the same browser session.
  await api('member.permissions', { member: staff.hr.member, permissions: ['people.manage'] })
  await read(hr, 404)
  await html(`${path}?file=evidence`, hr, 404)
  // A hold on a departing HR reviewer keeps their original attribution in custody.
  // Their departure must leave the employee's decision and carrier receipt usable.
  const reviewer = staff.hr
  await api('leaver.start', { period: reviewer.period, template: templates.leaver, endDate: day(-1), reason: 'Resigned' })
  for (const open of (await api(`people/${reviewer.person}`)).cases.filter(item => item.status === 'open')) {
    for (const task of (await api(`cases/${open.id}`)).tasks.filter(task => task.status === 'open')) {
      await api('task.complete', { task: task.id, evidence: 'Reviewed departure' })
    }
    await api('case.complete', { case: open.id })
  }
  await api('retention.adopt', { version: '2026-10-21' })
  await api('hold.place', { scope: 'person', ref: reviewer.person, reason: 'Personnel review', reviewDate: day(30) })
  await api('erasure.request', { person: reviewer.person, source: 'own_request', receivedOn: today })
  const preview = await api(`erasure/preview?person=${reviewer.person}`)
  assert.deepEqual(preview.blockers, [])
  await api('erasure.confirm', { person: reviewer.person, digest: preview.digest })
  assert.equal((await read()).status, 'carrier_confirmed')
  assert.equal(await html(`${path}?file=confirmation`, employee), Buffer.from(confirmationFile.base64, 'base64').toString())
  const decision = (await as(employee, `self-changes/${id}`)).decision
  assert.equal(decision.comment, 'Evidence reviewed')
  assert.notEqual(decision.by, reviewer.member)
  const held = (await api('retained')).records
  assert.ok(held.some(r => r.table === 'wl_benefit_files' && r.hold && r.values.change_id === id && r.values.recorded_by === reviewer.member))
  console.log('BENEFITS-001 private birth and marriage requests, HR review, dated elections and matching carrier confirmation PASS')
} finally {
  await h.close()
}
