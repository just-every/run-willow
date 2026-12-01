// Shared handoffs retain the other workers' frozen lines after erasure.
import assert from 'node:assert/strict'
import { genericColumns } from './phase2-fixtures.mjs'
import { today, day } from './regression-fixture.mjs'
import { browserEvidence, confirmThroughBrowser } from './retention-browser.mjs'

export async function payrollErasure(h, owner, f) {
  const api = f.api, target = await f.join('nina'), peer = await f.join('omar')
  await api('leaver.start', { period: target.period, template: f.templates.leaver, endDate: day(-1), reason: 'Left' })
  for (const item of (await api(`people/${target.person}`)).cases.filter(row => row.status === 'open')) {
    for (const task of (await api(`cases/${item.id}`)).tasks) await api('task.complete', { task: task.id, evidence: 'Complete' })
    await api('case.complete', { case: item.id })
  }
  let serial = 20
  for (const person of await api('people')) {
    for (const period of (await api(`people/${person.id}`)).employment ?? []) {
      if (!period.payrollId) await api('period.payroll', { period: period.id, payrollId: `synthetic-willow-${++serial}` })
      const initial = period.terms.find(term => term.status === 'active' && term.effectiveFrom === period.startDate)
      if (initial && (!initial.pay || initial.pay.basis === 'unknown' || initial.pay.amountCents === null)) {
        const current = (await api(`people/${person.id}`)).employment.find(item => item.id === period.id)
        await api('compensation.pay', { person: person.id, period: period.id, revision: current.revision, effectiveFrom: period.startDate, payBasis: 'hourly', payAmount: '28.50', reason: 'Confirm imported starting pay before the shared handoff' })
      }
    }
  }
  await api('payroll.layout', { format: 'generic', columns: genericColumns })
  const draft = await api('payroll.draft', { periodStart: day(-100), periodEnd: today })
  const file = await api('payroll.preview', { batch: draft.id })
  await api('payroll.export', { batch: draft.id, previewRevision: file.previewRevision })
  await api('payroll.acknowledge', { batch: draft.id, reference: 'synthetic-willow-12' })
  const before = await api(`payroll/${draft.id}`)
  assert.ok(before.lines.some(row => row.person === target.person) && before.lines.some(row => row.person === peer.person))
  assert.equal((await h.raw(`/app/payroll/${draft.id}.csv`, { cookie: owner })).status, 200)
  const dates = { periodStart: day(-100), periodEnd: today }
  const rosterPath = `payroll/roster?${new URLSearchParams(dates)}`
  const roster = await api(rosterPath)
  for (const person of [target, peer]) {
    const row = roster.rows.find(item => item.period === person.period)
    await api('payroll.roster.record', {
      ...dates, period: row.period, sourceRevision: row.sourceRevision, observedOn: today, employmentStatus: row.willow.employmentStatus,
      payBasis: row.willow.pay.basis, payAmount: (row.willow.pay.amountCents / 100).toFixed(2), currency: row.willow.pay.currency,
    })
  }
  const observed = await api(rosterPath)
  const erasedObservation = observed.rows.find(row => row.person === target.person).evidence
  const peerObservation = observed.rows.find(row => row.person === peer.person).evidence
  await api('erasure.request', { person: target.person, source: 'own_request', receivedOn: today })
  const preview = await api(`erasure/preview?person=${target.person}`)
  assert.deepEqual(preview.blockers, [])
  assert.equal(preview.items.find(row => row.id === 'payroll_batches').disposition, 'retained')
  assert.equal(preview.items.find(row => row.id === 'payroll_roster').disposition, 'retained')
  const erased = await confirmThroughBrowser(h, owner, target.person) ?? await api('erasure.confirm', { person: target.person, digest: preview.digest })
  const rosterAfterErasure = await api(rosterPath)
  assert.ok(!rosterAfterErasure.rows.some(row => row.person === target.person || row.evidence?.id === erasedObservation.id))
  assert.deepEqual(rosterAfterErasure.rows.find(row => row.person === peer.person).evidence, peerObservation)
  const after = await api(`payroll/${draft.id}`)
  assert.deepEqual(after.lines, before.lines.filter(row => row.person !== target.person))
  assert.equal(after.filePreview, null)
  assert.equal(after.erasureReceipt, erased.receipt)
  assert.ok(!JSON.stringify(after).includes(target.person) && !JSON.stringify(after).includes('nina'))
  const download = await h.raw(`/app/payroll/${draft.id}.csv`, { cookie: owner })
  assert.equal(download.status, 409)
  assert.ok(!download.headers.get('content-type')?.includes('text/csv'), 'withdrawal never serves a CSV')
  assert.ok(!(await download.text()).includes('nina@example.com'), 'the refusal carries no erased identity')
  const custody = (await api('retained')).records.filter(row => row.person === erased.label && row.store === 'payroll_batches')
  assert.equal(custody.length, 1)
  assert.deepEqual(custody[0].values.lines, before.lines.filter(row => row.person === target.person))
  assert.ok(!JSON.stringify(custody).includes(peer.person), 'retained payroll slice contains no other worker')
  const retainedObservation = (await api('retained')).records.find(row => row.person === erased.label && row.store === 'payroll_roster')
  assert.equal(retainedObservation.values.id, erasedObservation.id)
  const receipt = await api(`erasure/receipts/${erased.receipt}`)
  assert.ok(receipt.providerRequests.some(row => row.provider === 'Payroll provider (exported handoff files)' && row.open))
  await browserEvidence(h, owner, [['payroll-redacted', `/app/payroll/${draft.id}`], ['directory-after-erasure', '/app/people'], ['access-after-erasure', '/app/access']])
}
