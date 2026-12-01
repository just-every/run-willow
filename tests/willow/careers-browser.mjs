import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

export async function careersBrowser(h, staff, edge) {
 const { chromium } = await import(process.env.WILLOW_PLAYWRIGHT_PATH ? pathToFileURL(process.env.WILLOW_PLAYWRIGHT_PATH).href : '@playwright/test')
 const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
 try {
  const hrContext = await browser.newContext({ ignoreHTTPSErrors: true })
  await hrContext.addCookies(staff.hr.cookie.split('; ').map(cookie => ({
   name: cookie.slice(0, cookie.indexOf('=')), value: cookie.slice(cookie.indexOf('=') + 1), url: h.origin,
  })))
  const candidateContext = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } })
  const hr = await hrContext.newPage(), candidate = await candidateContext.newPage()
  const asHr = (path, body, status) => h.api(path, staff.hr.cookie, body, status)
  const stages = ['Applied', 'Screen', 'Interview']
  const members = [staff.managera.member]
  const title = 'Customer success specialist'
  const job = await asHr('hiring.opening', { name: title, stages, members })
  const draft = await asHr('hiring.opening', { name: 'Private headcount review', stages, members })
  const jobPath = `/careers/${job.id}`
  const internalPath = `/app/hiring/openings/${job.id}`
  const pipeline = () => asHr(`hiring/openings/${job.id}`)
  const publish = revision => ({ opening: job.id, revision, action: 'publish' })
  await asHr('hiring.posting', publish(job.revision), 409)
  await h.api('hiring.posting', staff.managera.cookie, { opening: job.id, revision: job.revision, action: 'approve' }, 403)
  assert.equal((await candidate.goto(h.origin + jobPath)).status(), 404)

  await hr.goto(h.origin + '/app/hiring')
  await hr.getByRole('link', { name: title, exact: true }).click()
  const save = async name => {
   await hr.getByRole('button', { name, exact: true }).click()
   await hr.waitForURL(url => url.pathname === internalPath && url.searchParams.has('notice'))
  }
  await hr.getByLabel('Department', { exact: true }).fill('Customer success')
  await hr.getByLabel('Location', { exact: true }).fill('Denver, CO')
  await hr.getByLabel('Employment type', { exact: true }).fill('Full-time')
  await hr.getByLabel('Job description', { exact: true }).fill('Help new customers adopt the product.')
  await hr.getByLabel('Minimum pay (USD)', { exact: true }).fill('60000')
  await hr.getByLabel('Maximum pay (USD)', { exact: true }).fill('75000')
  await save('Save posting details')
  await save('Approve opening')
  await asHr('hiring.posting', publish(job.revision), 409)
  await candidate.goto(h.origin + '/careers')
  assert.equal(await candidate.getByRole('link', { name: title, exact: true }).count(), 0)
  assert.equal((await candidate.goto(h.origin + jobPath)).status(), 404)
  await save('Publish opening')
  await candidate.goto(h.origin + '/careers')
  assert.ok(await candidate.getByRole('heading', { name: 'Careers at Recovery example' }).isVisible())
  assert.ok(await candidate.getByText('$60,000–$75,000 USD per year', { exact: true }).isVisible())
  assert.equal(await candidate.getByRole('link', { name: 'Private headcount review' }).count(), 0)
  assert.equal((await candidateContext.request.get(h.origin + `/careers/${draft.id}`)).status(), 404)
  await candidate.getByRole('link', { name: title, exact: true }).click()
  assert.ok(await candidate.getByRole('heading', { name: title, exact: true }).isVisible())
  assert.ok(await candidate.getByText('$60,000–$75,000 USD per year', { exact: true }).isVisible())
  assert.ok(await candidate.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.equal(await candidate.locator('form input').count(), 3)
  const fill = async (page, name, email) => {
   await page.getByLabel('Full name', { exact: true }).fill(name)
   await page.getByLabel('Contact email', { exact: true }).fill(email)
  }
  const email = 'mara.careers@example.test'
  await fill(candidate, 'Mara Lin', email)
  let retries
  const retry = async route => {
   if (route.request().method() !== 'POST') return route.continue()
   const responses = await Promise.all([route.fetch({ maxRedirects: 0 }), route.fetch({ maxRedirects: 0 })])
   retries = responses.map(response => response.status())
   await route.fulfill({ response: responses[0] })
  }
  await candidate.route(h.origin + jobPath, retry)
  await candidate.getByRole('button', { name: 'Submit application' }).click()
  await candidate.waitForURL('**/careers?submitted=1')
  assert.equal(await candidate.getByRole('status').innerText(), 'Application received.')
  assert.deepEqual(retries, [303, 303])
  const applications = (await pipeline()).candidates
  assert.deepEqual(applications.map(app => [app.name, app.contact_email, app.source, app.stage]),
   [['Mara Lin', email, 'Careers page', 'Applied']])
  const [application] = applications
  assert.ok(!(await candidate.locator('body').innerText()).includes(email))

  // Self-identification is available through the existing, separately delivered invitation.
  const appPath = `hiring/applications/${application.id}`
  assert.equal((await h.raw(`/api/willow/${appPath}`)).status, 401)
  const teamView = () => h.api(appPath, staff.managera.cookie)
  const before = await teamView()
  assert.equal(before.timeline[0].actorName, 'Careers page')
  await asHr('hiring.selfId.invite', { application: application.id, phase: 'pre-offer' })
  const mail = edge.messages.findLast(message => message.personalizations.some(row => row.to.some(to => to.email === email)))
  const link = mail.content.map(content => content.value.match(/https?:[^\s"<>]+\/applicant-self-id\/[^\s"<>]+/)?.[0]).find(Boolean)
  assert.ok(link)
  const selfId = new URL(link).pathname
  const answer = await h.raw(selfId, { body: { hispanic: 'yes', sex: 'female' } })
  assert.equal(answer.status, 200)
  assert.deepEqual(await teamView(), before)
  await h.api(`eeo/applicants/${application.id}`, staff.managera.cookie, undefined, 403)

  const pending = await candidateContext.newPage()
  await pending.goto(h.origin + jobPath)
  await fill(pending, 'Late applicant', 'late@example.test')
  await save('Close opening')
  const [rejected] = await Promise.all([
   pending.waitForResponse(response => response.request().method() === 'POST'),
   pending.getByRole('button', { name: 'Submit application' }).click(),
  ])
  assert.equal(rejected.status(), 404)
  assert.ok(await pending.getByRole('heading', { name: 'Opening unavailable' }).isVisible())
  assert.equal((await candidate.goto(h.origin + jobPath)).status(), 404)
  await candidate.goto(h.origin + '/careers')
  assert.equal(await candidate.getByRole('link', { name: title, exact: true }).count(), 0)
  assert.deepEqual((await pipeline()).candidates.map(app => app.id), [application.id])
  await h.api('hiring.move', staff.managera.cookie, { application: application.id, revision: 1, stage: 'Screen' })
  assert.deepEqual((await teamView()).timeline.map(event => event.to_stage), ['Applied', 'Screen'])
 } finally {
  await browser.close()
 }
}
