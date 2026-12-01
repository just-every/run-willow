import assert from 'node:assert/strict'
import { approvePolicy } from './approve-policy.mjs'

export async function policyImpactProof(h, cookie, ids, today, addDays) {
  const owner = (path, body, status) => h.api(path, cookie.owner, body, status)
  const hr = (path, body, status) => h.api(path, cookie.hana, body, status)
  const year = Number(today.slice(0, 4))
  const from = `${year}-12-31`, through = `${year + 1}-01-04`
  const cutover = addDays(from, -1), transferDate = addDays(from, 2), rehireDate = addDays(from, 1)
  const short = (await owner('schedule.create', { name: 'PTO preview short week', mon: '4', tue: '4', wed: '4', thu: '4', fri: '4' })).id
  const long = (await owner('schedule.create', { name: 'PTO preview long week', mon: '8', tue: '8', wed: '8', thu: '8', fri: '8' })).id
  const nextLocation = (await owner('location.create', { name: 'PTO preview transfer location', timezone: 'Australia/Sydney' })).id
  const join = (name, key, fields = {}) => owner('joiner.start', {
    template: ids.joinerTemplate, legalName: name, workEmail: `${key}@example.com`, startDate: addDays(from, -60),
    employmentType: 'full_time', jobTitle: 'Coordinator', locationId: ids.sydney, scheduleId: short,
    payBasis: 'hourly', payAmount: '42.37', phone: 'PTO-PREVIEW-PRIVATE-PHONE', ...fields,
  })
  const account = async (person, policy, openingHours, date = cutover) => {
    const opened = await hr('account.open', { period: person.period, policy, cutoverDate: date, openingHours, note: 'PTO-PREVIEW-PRIVATE-OPENING-NOTE' })
    await hr('account.approve', { account: opened.id })
    return opened.id
  }
  const rules = {
    kind: 'vacation', eligibility: { employmentTypes: ['full_time', 'part_time'], waitingDays: 0 },
    tiers: [{ afterMonths: 0, allowance: { unit: 'hours', amount: 0 } }],
    cadence: 'daily', proration: 'calendar_days', capMinutes: null, carryover: { capMinutes: 480, expiresOn: null }, locations: [],
  }
  const approved = await hr('policy.write', { name: 'Team PTO', summary: 'Current rules', accrualWeeks: '0', rules })
  await approvePolicy(owner, approved.id)
  const hourly = await join('Ari Hourly', 'pto-hourly', { employmentType: 'part_time' })
  const transfer = await join('Cam Transfer', 'pto-transfer')
  const former = await join('Drew Rehire', 'pto-rehire', { startDate: addDays(from, -380) })
  const oldAccount = await account(former, approved.policy, '50', addDays(from, -40))
  await owner('leaver.start', { period: former.period, endDate: addDays(from, -20), reason: 'PTO-PREVIEW-PRIVATE-END', template: ids.leaverTemplate })
  const rehire = await owner('joiner.start', {
    person: former.person, template: ids.joinerTemplate, startDate: rehireDate, employmentType: 'full_time',
    jobTitle: 'Coordinator', locationId: ids.sydney, scheduleId: short, payBasis: 'hourly', payAmount: '42.37',
  })
  const hourlyAccount = await account(hourly, approved.policy, '10')
  await account(transfer, approved.policy, '10')
  const move = scheduleId => owner('mover.schedule', {
    period: transfer.period, effectiveFrom: transferDate, locationId: nextLocation, scheduleId, reason: 'Planned transfer',
  })
  const scheduled = await move(short)
  const draft = await hr('policy.write', {
    policy: approved.policy, summary: 'Two days of service before eligibility, with a dated location rate and carryover limit', accrualWeeks: '0',
    rules: {
      ...rules, eligibility: { ...rules.eligibility, waitingDays: 2 },
      tiers: [{ afterMonths: 0, allowance: { unit: 'weeks', amount: 2 } }],
      carryover: { capMinutes: 120, expiresOn: '01-02' },
      locations: [{ locationId: nextLocation, reviewNote: 'Regional PTO review', tiers: [{ afterMonths: 0, allowance: { unit: 'weeks', amount: 10 } }],
        capMinutes: null, carryover: { capMinutes: 240, expiresOn: null } }],
    },
  })
  const leave = () => Promise.all([hourly, transfer, rehire].map(person => owner(`people/${person.person}?asOf=${through}`).then(record => record.leave)))
  const before = await leave()
  const settings = await h.raw('/app/settings', { cookie: cookie.hana })
  assert.equal(settings.status, 200)
  assert.match(await settings.text(), /action="\/app\/do\/policy.preview"/)
  const version = draft.id
  assert.equal((await owner('policy.approve', { version }, 409)).error, 'policy_review_required')
  await h.api('policy.preview', cookie.sam, { version, from, through }, 403)

  const url = await h.submit('policy.preview', cookie.hana, { version, from, through }, '/app/settings/leave-reviews/{id}')
  const page = await h.raw(url.pathname, { cookie: cookie.owner })
  assert.equal(page.status, 200)
  const html = await page.text()
  for (const name of ['Ari Hourly', 'Cam Transfer', 'Drew Rehire']) assert.ok(html.includes(name), name)
  assert.match(html, /action="\/app\/do\/policy.approve"/)
  const reviewId = url.pathname.split('/').pop()
  const path = `policy-reviews/${reviewId}`
  const review = await hr(path)
  await h.api(path, cookie.sam, undefined, 403)
  assert.equal((await h.raw(url.pathname, { cookie: cookie.sam })).status, 403)
  await hr('policy.approve', { version, review: reviewId }, 403)
  assert.equal((await owner('policy.approve', { version: approved.id, review: reviewId }, 409)).error, 'policy_review_required')
  assert.ok(!JSON.stringify(review).includes('PTO-PREVIEW-PRIVATE'))
  assert.ok(!html.includes('PTO-PREVIEW-PRIVATE'))
  const find = (impact, person) => impact.people.find(row => row.period === person.period)
  const yDays = y => (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / 86400000
  const earned = (annual, days, y = year + 1) => annual * days / yDays(y)
  const ari = find(review, hourly)
  assert.equal(ari.account, hourlyAccount)
  assert.equal(ari.current.accrualMinutes, 0)
  assert.equal(ari.proposed.accrualMinutes, Math.round(earned(2400, 1, year) + earned(2400, 4)))
  assert.equal(ari.current.carryoverMinutes, 480)
  assert.deepEqual(ari.proposed.carryover.map(event => [event.date, event.event, event.carryoverMinutes ?? event.expiredMinutes]),
    [[rehireDate, 'clamp', 120], [addDays(from, 3), 'expiry', 120]])
  assert.equal(ari.proposed.vestedMinutes, ari.proposed.accrualMinutes - Math.round(earned(2400, 1, year)))
  const cam = find(review, transfer)
  assert.deepEqual(cam.proposed.timeline.map(span => [span.from, span.scheduleId, span.annualMinutes]),
    [[from, short, 2400], [transferDate, short, 12000]])
  const drew = find(review, rehire)
  assert.equal(drew.account, null)
  assert.ok(!review.people.some(row => row.account === oldAccount || row.period === former.period))
  assert.deepEqual(drew.proposed.timeline.map(span => [span.from, span.eligible, span.reason, span.tierMonths]),
    [[rehireDate, false, 'waiting_period', 0], [addDays(from, 3), true, null, 0]])
  assert.equal(drew.current.timeline[0].eligible, true)
  assert.equal(drew.proposed.vestedMinutes, Math.round(earned(2400, 2)))
  assert.deepEqual(await leave(), before, 'Preview leaves signed-off balances, ledger and accrual explanations untouched')

  await owner('terms.cancel', { terms: scheduled.terms, reason: 'Correct the transfer working hours' })
  await move(long)
  assert.equal((await owner('policy.approve', { version, review: reviewId }, 409)).error, 'policy_review_stale')
  assert.equal((await owner(path, undefined, 409)).error, 'policy_review_stale')
  const stalePage = await h.raw(url.pathname, { cookie: cookie.owner })
  assert.equal(stalePage.status, 409)
  assert.match(await stalePage.text(), /href="\/app\/settings#leave-policies"/)
  const fresh = await hr('policy.preview', { version, from, through })
  const revised = find(fresh, transfer)
  assert.deepEqual(revised.proposed.timeline.map(span => [span.from, span.scheduleId, span.annualMinutes]),
    [[from, short, 2400], [transferDate, long, 24000]])
  assert.ok(revised.proposed.accrualMinutes > cam.proposed.accrualMinutes)
  assert.equal((await owner('policy.approve', { version, review: fresh.id })).status, 'approved')
  await owner('policy.approve', { version, review: fresh.id }, 409)
  assert.deepEqual(await leave(), before, 'Approval keeps balances, ledger and existing account versions unchanged')
  await hr('leave.accrue', { account: hourlyAccount, through })
  assert.equal((await leave())[0].accounts.find(row => row.id === hourlyAccount).balanceMinutes, ari.current.vestedMinutes)
  const newAccount = { period: rehire.period, policy: approved.policy, openingHours: '0', note: 'New employment period' }
  assert.equal((await hr('account.open', { ...newAccount, cutoverDate: rehireDate }, 409)).error, 'policy_not_eligible')
  const opened = await hr('account.open', { ...newAccount, cutoverDate: addDays(rehireDate, 2) })
  assert.equal((await leave())[2].accounts.find(row => row.id === opened.id).policy.versionId, version)

  const legacy = await hr('policy.write', { name: 'Legacy PTO', summary: 'Round one manual accrual range', accrualWeeks: '0.04' })
  await approvePolicy(owner, legacy.id)
  const legacyAccount = await account(hourly, legacy.policy, '0', addDays(from, -3))
  const legacyDraft = await hr('policy.write', { policy: legacy.policy, summary: 'Increase the weekly allowance', accrualWeeks: '0.3' })
  const legacyReview = find(await hr('policy.preview', { version: legacyDraft.id, from, through: rehireDate }), hourly)
  const legacyAccrual = await hr('leave.accrue', { account: legacyAccount, through: rehireDate })
  assert.equal(legacyAccrual.minutes, 1, 'The legacy engine rounds once for the full unposted range')
  assert.equal(legacyReview.current.vestedMinutes, legacyAccrual.minutes, 'Preview matches the legacy engine when unposted days precede the review')
  assert.equal(legacyReview.proposed.vestedMinutes, 2, 'The draft rate applies only to days in the review')

  const unscheduled = await join('Casey No Schedule', 'pto-no-schedule', { scheduleId: '' })
  const departing = await join('Robin Leaving', 'pto-leaving')
  await owner('leaver.start', { period: departing.period, endDate: rehireDate, reason: 'Season ended', template: ids.leaverTemplate })
  const hoursDraft = await hr('policy.write', { name: 'Hours-based PTO', summary: 'Fixed hours with carryover expiry', accrualWeeks: '0', rules: {
    ...rules, tiers: [{ afterMonths: 0, allowance: { unit: 'hours', amount: 365 } }], carryover: { capMinutes: 120, expiresOn: '01-02' },
  } })
  const hoursReview = await hr('policy.preview', { version: hoursDraft.id, from, through })
  const missing = find(hoursReview, unscheduled)
  assert.equal(missing.proposed.timeline[0].eligible, true, 'A fixed allowance can accrue with no working schedule')
  assert.deepEqual(missing.issues, ['missing_schedule'], 'HR sees that the schedule needed to book leave is missing')
  const ending = find(hoursReview, departing).proposed
  const decemberCredit = Math.round(earned(365 * 60, 1, year))
  assert.deepEqual(ending.carryover.map(event => [event.date, event.event, event.carryoverMinutes ?? event.expiredMinutes]),
    [[rehireDate, 'clamp', decemberCredit], [addDays(rehireDate, 2), 'expiry', decemberCredit]], 'Projected carryover expires on the first day it can no longer be used')
  assert.equal(ending.vestedMinutes, ending.accrualMinutes - decemberCredit)
}
