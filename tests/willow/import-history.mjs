import assert from 'node:assert/strict'
import { compensationHistoryCsv, historyEmployeesCsv, jobHistoryCsv } from './fixtures.mjs'
import { file, harness } from './harness.mjs'
import { imports } from './import-transport.mjs'

export async function proveBamboohrHistory() {
  const h = await harness()
  try {
    assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Olive Owner' } })).status, 303)
    const owner = await h.signIn(h.vars.OWNER_EMAIL)
    assert.equal((await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
    await h.api('employer.configure', owner, { name: 'Example Engineering', timezone: 'Australia/Perth', country: 'AU', currency: 'AUD' })
    const operator = imports(h, owner)
    const inputs = {
      employees: file('employees.csv', historyEmployeesCsv),
      jobHistory: file('job-history.csv', jobHistoryCsv),
      compensationHistory: file('compensation-history.csv', compensationHistoryCsv),
    }
    const people = () => h.api('people', owner)
    const profile = (person, date, reader = owner) => h.api(`people/${person}?asOf=${date}`, reader)
    const formPreview = async (uploads = inputs, catchup = false) => {
      const form = new FormData()
      for (const [field, upload] of Object.entries(uploads)) {
        form.set(field, new Blob([Buffer.from(upload.base64, 'base64')], { type: 'text/csv' }), upload.filename)
      }
      if (catchup) form.set('catchup', 'yes')
      const response = await h.raw('/app/import/preview', { cookie: owner, form })
      const html = await response.text()
      assert.equal(response.status, 200, html.replace(/<[^>]*>/g, ' ').slice(-1300))
      return {
        html,
        planId: html.match(/name="planId" value="([^"]+)"/)?.[1],
        fingerprint: html.match(/name="fingerprint" value="([^"]+)"/)?.[1],
      }
    }
    const applyForm = async plan => {
      assert.ok(plan.planId && plan.fingerprint, 'the page submits the reviewed plan')
      const response = await h.raw('/app/import/execute', {
        cookie: owner, form: new URLSearchParams({ action: 'apply', planId: plan.planId, fingerprint: plan.fingerprint }),
      })
      assert.equal(response.status, 303, await response.text())
    }

    const uploadPage = await (await h.raw('/app/import', { cookie: owner })).text()
    assert.match(uploadPage, /name="jobHistory"/)
    assert.match(uploadPage, /name="compensationHistory"/)
    const cyclic = { ...inputs, jobHistory: file('job-history.csv',
      jobHistoryCsv + 'E801,2024-03-01,Engineering Manager,Platform,Perth,Sable Mora,Operations\r\n') }
    assert.equal((await operator.plan(cyclic, { status: 409 })).error, 'manager_cycle')
    const monthlyRates = Array.from({ length: 105 }, (_, index) => {
      const date = new Date(Date.UTC(2025, index, 1)).toISOString().slice(0, 10)
      return `${2000 + index},802,E802,${date},44.00,Hourly,Hour,AUD,Monthly rate\r\n`
    }).join('')
    const exportColumns = {
      ...inputs,
      employees: file('employees.csv', historyEmployeesCsv.replace(/^(id|801|802),/gm, '')),
      compensationHistory: file('compensation-history.csv',
        'id,employeeId,employeeNumber,startDate,rate,type,paidPer,currency,Change Reason\r\n'
        + '1201,802,E802,2021-04-15,€42.37,Hourly,Hour,,Merit\r\n'
        + '1202,802,E802,2022-04-15,USD 45.00 EUR,Hourly,Hour,,Correction\r\n'
        + '1203,802,E802,2023-04-15,43.00,Hourly,Hour,AUD,Merit,Unexpected value\r\n' + monthlyRates),
    }
    const exported = await operator.plan(exportColumns)
    assert.equal(exported.history.find(row => row.kind === 'Compensation').pay.currency, 'EUR')
    assert.ok(exported.attention.some(row => row.reason === 'Unmapped columns: id, Change Reason'))
    assert.ok(exported.rejected.some(row => row.reason.includes('nonnegative yearly salary or hourly rate')))
    assert.ok(exported.rejected.some(row => row.reason.includes('more cells than headings')))
    assert.ok(!Object.hasOwn(exported, 'carry'), 'review returns proposed changes without echoing original bytes')
    await operator.apply(exported)
    const byNumber = (await people()).find(person => person.name === 'Sable Mora').id
    const longHistory = (await profile(byNumber, '2021-04-15')).employment[0].terms
    assert.equal(longHistory.length, 109)
    assert.deepEqual(longHistory.find(term => term.inForce).pay,
      { amountCents: 4237, basis: 'hourly', currency: 'EUR' })
    await operator.undo(exported)
    const preview = await formPreview()
    const before = await people()
    assert.ok(!before.some(person => person.name === 'Sable Mora'), 'preview leaves the directory unchanged')
    assert.match(preview.html, /6 dated source rows/)
    assert.match(preview.html, /Engineering Lead/)
    assert.match(preview.html, /103,456\.78 per year/)
    for (const warning of [/outside the imported employment period/, /does not match an unambiguous employee/, /nonnegative yearly salary or hourly rate/, /conflicting history rows/, /Unmapped columns: Division/, /repeated history row/]) {
      assert.match(preview.html, warning)
    }
    await applyForm(preview)
    assert.equal((await operator.reconcile(preview)).ok, true)
    const imported = await people(), sable = imported.find(person => person.name === 'Sable Mora').id
    assert.equal(imported.length, before.length + 2)
    const checkpoints = [
      ['2021-01-04', 'Engineer I', 'Field Engineering', 'unknown', null, 'AUD'],
      ['2021-04-15', 'Engineer I', 'Field Engineering', 'salary', 6723111, 'AUD'],
      ['2023-02-01', 'Engineer I', 'Field Engineering', 'hourly', 4237, 'AUD'],
      ['2023-08-01', 'Engineer II', 'Platform', 'hourly', 4237, 'AUD'],
      ['2024-01-01', 'Engineering Lead', 'Platform', 'salary', 10345678, 'USD'],
    ]
    for (const [date, title, department, basis, amountCents, currency] of checkpoints) {
      const view = await profile(sable, date)
      const term = view.employment[0].terms.find(version => version.inForce)
      assert.deepEqual([view.current.jobTitle, term.department.name, term.location.name, term.manager.name, term.pay],
        [title, department, 'Perth', 'Quin Feeney', { basis, amountCents, currency }])
    }
    const latest = await profile(sable, '2024-01-01')
    const terms = latest.employment[0].terms
    assert.deepEqual(terms.map(row => row.effectiveFrom), ['2024-01-01', '2023-08-01', '2022-09-01', '2021-04-15', '2021-01-04'])
    const repeat = await formPreview()
    assert.equal(repeat.planId, preview.planId)
    await applyForm(repeat)
    assert.deepEqual((await profile(sable, '2024-01-01')).employment[0].terms, terms)

    const incomplete = await operator.plan({ ...inputs, compensationHistory: undefined }, { catchup: true })
    assert.match(incomplete.rejected.map(row => row.reason).join('\n'), /omits previously imported job or compensation dates/)
    await operator.undo(incomplete)
    const corrected = await operator.plan({ ...inputs,
      compensationHistory: file('compensation-history.csv', compensationHistoryCsv.replace('67,231.11', '68,231.11')),
    }, { catchup: true })
    assert.equal(corrected.summary.updated, 1)
    await operator.apply(corrected)
    assert.equal((await operator.reconcile(corrected)).ok, true)
    const payOn = async date => (await profile(sable, date)).employment[0].terms.find(term => term.inForce).pay.amountCents
    assert.equal(await payOn('2021-04-15'), 6823111)
    assert.equal((await operator.undo(corrected)).job.state, 'undone')
    assert.equal(await payOn('2021-04-15'), 6723111)

    assert.equal((await operator.undo(preview)).job.state, 'undone')
    assert.deepEqual(await people(), before)

    const next = await formPreview()
    await applyForm(next)
    const period = (await profile(sable, '2024-01-01')).employment[0]
    await h.api('mover.schedule', owner, { period: period.id, effectiveFrom: '2025-06-01', reason: 'Willow job change', jobTitle: 'Principal Engineer' })
    const blocked = await formPreview({ ...inputs,
      compensationHistory: file('compensation-history.csv', compensationHistoryCsv.replace('67,231.11', '70,231.11')),
    }, true)
    assert.match(blocked.html, /employees\.csv row 3: Native edit conflict/)
    assert.doesNotMatch(blocked.html, /70,231\.11/)
    await operator.undo(blocked)
    assert.equal((await operator.request('undo', { planId: next.planId }, 409)).error, 'undo_blocked')
    assert.equal((await profile(sable, '2025-06-01')).current.jobTitle, 'Principal Engineer')
    assert.equal((await profile(sable, '2021-04-15')).employment[0].terms.find(term => term.inForce).pay.amountCents, 6723111)

    const quin = (await people()).find(person => person.name === 'Quin Feeney')
    await h.api('access.give', owner, { person: quin.id })
    const manager = await h.signIn('quin.feeney@example.com', { requested: true })
    assert.ok((await h.api('me', manager)).manages.includes(sable))
    const redacted = await profile(sable, '2021-04-15', manager)
    assert.equal(redacted.current.jobTitle, 'Engineer I')
    assert.ok(redacted.employment[0].terms.length > 1)
    assert.ok(redacted.employment[0].terms.every(term => !Object.hasOwn(term, 'pay')))
    const managerPage = await h.raw(`/app/people/${sable}?asOf=2021-04-15`, { cookie: manager })
    assert.equal(managerPage.status, 200)
    const managerHtml = await managerPage.text()
    assert.match(managerHtml, /Engineer I/)
    assert.doesNotMatch(managerHtml, /67,?231\.11|103,?456\.78|6723111|10345678/)
    assert.equal((await h.raw('/app/import', { cookie: manager })).status, 403)
    await imports(h, manager).request('status', { planId: next.planId }, 401)
  } finally {
    await h.close()
  }
}
