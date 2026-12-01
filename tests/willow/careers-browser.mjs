import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium, expect } from '@playwright/test'
import { evidenceDirectory } from './evidence.mjs'
import { harness } from './harness.mjs'
import { fixture } from './regression-fixture.mjs'

let invitation
const h = await harness({ provider: async request => {
  const message = await request.json()
  for (const content of message.content ?? []) {
    invitation ??= content.value.match(/https?:[^\s"<>]+\/applicant-self-id\/[a-f0-9]{64}/)?.[0]
  }
  return new Response(null, { status: 202 })
} })
let browser
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const { id: ownerMember } = await h.api('me', owner)
  const incomplete = await h.api('hiring.opening', owner, { name: 'Pre-setup opening', stages: ['New', 'Interview'], members: [ownerMember] })
  const approvedBeforeSetup = await h.api('hiring.posting.approve', owner, { opening: incomplete.id, revision: incomplete.revision,
    location: 'Oakland, CA', description: 'Review incoming orders.', payMin: 24, payMax: 27, payPeriod: 'hour' })
  const refusedPublish = await h.api('hiring.posting.publish', owner, { opening: incomplete.id, revision: approvedBeforeSetup.revision }, 409)
  assert.equal(refusedPublish.error, 'employer_not_configured')
  const { staff } = await fixture(h, owner)
  const employer = 'Harbor and Field Cooperative for Regional Design, Manufacturing and Distribution'
  await h.api('employer.configure', owner, { name: employer, timezone: 'UTC', country: 'US', currency: 'USD' })
  const { hr, managera } = staff
  const api = (path, body, status) => h.api(path, hr.cookie, body, status)
  const opening = { name: 'Support engineer', stages: ['New', 'Interview'], members: [managera.member] }
  const draft = await api('hiring.opening', { ...opening, name: 'Internal draft' })
  const job = await api('hiring.opening', opening)
  const jobPath = `/careers/${job.id}`
  const internalPath = `/app/hiring/openings/${job.id}`
  const form = fields => new URLSearchParams({ name: 'Robin Morgan', contactEmail: 'robin@example.test', submission: randomUUID(), ...fields })
  const apply = (path, fields) => h.raw(path, { form: form(fields) })
  assert.equal((await api('hiring.posting.publish', { opening: job.id, revision: job.revision }, 409)).error, 'invalid_posting_transition')
  const approval = { opening: job.id, revision: job.revision, location: 'Oakland, CA',
    description: 'Help customers debug their integrations.', payMin: 85000, payMax: 105000, payPeriod: 'year' }
  await h.api('hiring.posting.approve', managera.cookie, approval, 403)
  await api('hiring.posting.approve', { ...approval, payMax: 80000 }, 400)

  browser = await chromium.launch({ headless: true })
  const staffContext = await browser.newContext({ ignoreHTTPSErrors: true })
  await staffContext.addCookies(hr.cookie.split('; ').map(part => {
    const equal = part.indexOf('=')
    return { name: part.slice(0, equal), value: part.slice(equal + 1), url: h.origin }
  }))
  const staffPage = await staffContext.newPage()
  const visitor = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } })
  async function save(button) {
    await staffPage.getByRole('button', { name: button, exact: true }).click()
    await staffPage.waitForURL(url => url.searchParams.has('notice') || url.searchParams.has('error'))
    await expect(staffPage.getByRole('alert')).toHaveCount(0)
  }

  await staffPage.goto(h.origin + '/app')
  await staffPage.getByRole('link', { name: 'Hiring', exact: true }).click()
  await staffPage.getByRole('link', { name: opening.name, exact: true }).click()
  assert.equal(new URL(staffPage.url()).pathname, internalPath)
  await staffPage.getByLabel('Posting location').fill(approval.location)
  await staffPage.getByLabel('Public job description').fill(approval.description)
  await staffPage.getByLabel('Minimum pay (whole USD)').fill(String(approval.payMin))
  await staffPage.getByLabel('Maximum pay (whole USD)').fill(String(approval.payMax))
  await save('Approve posting')

  await visitor.goto(h.origin + '/careers')
  await expect(visitor.getByRole('link', { name: employer })).toBeVisible()
  await expect(visitor.getByRole('link', { name: opening.name })).toHaveCount(0)
  assert.equal((await visitor.goto(h.origin + jobPath)).status(), 404)
  assert.equal((await visitor.goto(h.origin + `/careers/${draft.id}`)).status(), 404)
  assert.equal((await apply(jobPath)).status, 404)
  assert.equal((await apply(`/careers/${draft.id}`)).status, 404)

  await api('hiring.posting.publish', { opening: job.id, revision: job.revision }, 409)
  await save('Publish opening')

  await visitor.goto(h.origin + '/careers')
  await expect(visitor.getByRole('link', { name: 'Internal draft' })).toHaveCount(0)
  await expect(visitor.getByText('$85,000–$105,000 USD per year')).toBeVisible()
  await visitor.getByRole('link', { name: opening.name }).click()
  await expect(visitor.getByRole('heading', { name: opening.name })).toBeVisible()
  await expect(visitor.getByText(approval.description)).toBeVisible()
  assert.equal((await apply(jobPath, { name: 'a'.repeat(9000) })).status, 413)
  const duplicateField = form()
  duplicateField.append('contactEmail', 'different@example.test')
  assert.equal((await h.raw(jobPath, { form: duplicateField })).status, 400)
  for (const width of [1440, 390]) {
    await visitor.setViewportSize({ width, height: 900 })
    await visitor.evaluate(() => document.fonts.ready)
    assert.ok(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await visitor.screenshot({ path: `${evidenceDirectory}/HIRING-002-opening-${width}.png`, fullPage: true })
  }

  await visitor.getByLabel('Full name').fill('Robin Morgan')
  await visitor.getByLabel('Email address').fill('robin@example')
  const submission = await visitor.locator('input[name=submission]').inputValue()
  await visitor.getByRole('button', { name: 'Submit application' }).click()
  await expect(visitor.getByRole('alert')).toBeVisible()
  await expect(visitor.getByLabel('Full name')).toHaveValue('Robin Morgan')
  await expect(visitor.locator('input[name=submission]')).toHaveValue(submission)
  assert.equal((await api(`hiring/openings/${job.id}`)).candidates.length, 0)

  await visitor.getByLabel('Email address').fill('robin@example.test')
  const [posted, retryA, retryB] = await Promise.all([
    visitor.waitForResponse(response => response.url() === h.origin + jobPath && response.request().method() === 'POST'),
    apply(jobPath, { submission }),
    apply(jobPath, { submission }),
    visitor.getByRole('button', { name: 'Submit application' }).click(),
  ])
  assert.deepEqual([posted.status(), retryA.status, retryB.status], [303, 303, 303])
  await expect(visitor.getByRole('heading', { name: 'Application received' })).toBeVisible()
  assert.ok(!(await visitor.textContent('main')).includes('robin@example.test'))
  assert.equal((await apply(jobPath, { submission, name: 'Changed payload' })).status, 409)
  const jobs = await api(`hiring/openings/${job.id}`)
  assert.equal(jobs.candidates.length, 1)
  const [first] = jobs.candidates
  assert.deepEqual([first.name, first.contact_email, first.stage, first.source], ['Robin Morgan', 'robin@example.test', 'New', 'Careers page'])
  const application = `hiring/applications/${first.id}`
  const candidate = await h.api(application, managera.cookie)
  assert.deepEqual(candidate.timeline.map(event => [event.kind, event.actorName]), [['created', 'Applicant']])
  await h.api(application, staff.managerb.cookie, undefined, 404)
  assert.equal((await h.raw(`/api/willow/${application}`)).status, 401)
  await staffPage.reload()
  await expect(staffPage.getByRole('link', { name: 'Robin Morgan' })).toBeVisible()
  await visitor.goto(h.origin + jobPath)
  await expect(visitor.getByText('robin@example.test')).toHaveCount(0)
  await expect(visitor.getByRole('heading', { name: /self-identification/i })).toHaveCount(0)

  // Applicants can use the existing, separate EEO invitation after submitting.
  const delivered = await api('hiring.selfId.invite', { application: first.id, phase: 'pre-offer' })
  assert.equal(delivered.delivery.status, 'accepted')
  assert.ok(invitation, 'Captured a separate applicant invitation at the mail edge')
  await visitor.goto(invitation)
  await expect(visitor.getByRole('heading', { name: 'Voluntary self-identification' })).toBeVisible()
  const eeo = await h.raw(new URL(invitation).pathname, { body: { hispanic: 'no', races: ['asian'], sex: 'female' } })
  assert.equal(eeo.status, 200)
  assert.equal((await eeo.json()).raceEthnicity, 'asian')
  assert.deepEqual(await h.api(application, managera.cookie), candidate, 'The hiring team never sees the answers or completion')
  await api(`eeo/applicants/${first.id}`, undefined, 403)

  const second = await apply(jobPath)
  assert.equal(second.status, 303)
  assert.equal((await api(`hiring/openings/${job.id}`)).candidates.length, 2, 'A new submission using the same unverified contact email stays separate')
  const crossOrigin = await fetch(h.origin + jobPath, { method: 'POST', headers: { origin: 'https://other.example.test' }, body: form() })
  assert.equal(crossOrigin.status, 403)

  let limited
  for (let attempt = 0; attempt < 62; attempt++) {
    limited = await h.raw(jobPath, { form: form({ submission }), ip: '198.51.100.20' })
    if (limited.status === 429) break
    assert.equal(limited.status, 303)
  }
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
  assert.equal((await h.raw(jobPath, { form: form({ submission }), ip: '198.51.100.21' })).status, 303)
  assert.equal((await api(`hiring/openings/${job.id}`)).candidates.length, 2)

  await save('Close opening')
  assert.equal((await apply(jobPath)).status, 404)
  assert.equal((await apply(jobPath, { submission })).status, 404)
  await h.api('hiring.candidate', managera.cookie,
    { opening: job.id, name: 'Late applicant', contactEmail: 'late@example.test', source: 'Referral' }, 409)
  assert.equal((await api(`hiring/openings/${job.id}`)).candidates.length, 2)
  assert.equal((await visitor.goto(h.origin + jobPath)).status(), 404)
  await visitor.getByRole('link', { name: /open positions/i }).click()
  await expect(visitor.getByRole('link', { name: opening.name })).toHaveCount(0)
  console.log('HIRING-002 approval, publication, pay range, retried application, separate self-ID and closure: PASS')
} finally {
  await browser?.close()
  await h.close()
}
