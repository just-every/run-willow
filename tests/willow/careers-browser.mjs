import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { evidenceDirectory } from './evidence.mjs'
import { harness } from './harness.mjs'
import { fixture } from './regression-fixture.mjs'

const h = await harness()
let browser
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const { staff } = await fixture(h, owner)
  const { hr, managera } = staff
  const api = (path, body, status) => h.api(path, hr.cookie, body, status)
  const opening = { name: 'Support engineer', stages: ['New', 'Interview'], members: [managera.member] }
  const draft = await api('hiring.opening', { ...opening, name: 'Internal draft' })
  const job = await api('hiring.opening', opening)
  const jobPath = `/careers/${job.id}`
  const internalPath = `/app/hiring/openings/${job.id}`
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
  await expect(visitor.getByRole('link', { name: 'Recovery example' })).toBeVisible()
  await expect(visitor.getByRole('link', { name: opening.name })).toHaveCount(0)
  assert.equal((await visitor.goto(h.origin + jobPath)).status(), 404)
  assert.equal((await visitor.goto(h.origin + `/careers/${draft.id}`)).status(), 404)

  await api('hiring.posting.publish', { opening: job.id, revision: job.revision }, 409)
  await save('Publish opening')

  await visitor.goto(h.origin + '/careers')
  await expect(visitor.getByRole('link', { name: 'Internal draft' })).toHaveCount(0)
  await expect(visitor.getByText('$85,000–$105,000 USD per year')).toBeVisible()
  await visitor.getByRole('link', { name: opening.name }).click()
  await expect(visitor.getByRole('heading', { name: opening.name })).toBeVisible()
  await expect(visitor.getByText(approval.description)).toBeVisible()
  await visitor.evaluate(() => document.fonts.ready)
  assert.ok(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await visitor.screenshot({ path: `${evidenceDirectory}/HIRING-002-opening-390.png`, fullPage: true })

  await save('Close opening')
  assert.equal((await visitor.reload()).status(), 404)
  await visitor.getByRole('link', { name: /open positions/i }).click()
  await expect(visitor.getByRole('link', { name: opening.name })).toHaveCount(0)
  console.log('HIRING-002 HR approval, publication, pay range and closure: PASS')
} finally {
  await browser?.close()
  await h.close()
}
