import assert from 'node:assert/strict'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { evidenceDirectory } from './evidence.mjs'
import { chromium } from '@playwright/test'
import { command, serving } from './cli.mjs'
import { freePort } from './harness.mjs'

const root = process.cwd()
assert.equal(process.env.WILLOW_TEST_CHECKOUT, '1', 'Use a disposable Willow checkout')
await assert.rejects(access('.dev.vars'), { code: 'ENOENT' })
// Use setup's non-committing mode in this disposable checkout.
process.env.CI = 'true'

const email = 'owner@example.test'
const company = {
  name: 'Juniper Field Services', timeZone: 'America/Chicago', locale: 'en-US', currency: 'USD',
  about: 'Field teams review their weekly schedule here.',
}
await command(root, ['install'])
await mkdir('exports', { recursive: true })
await writeFile('exports/native-open-answers.json', JSON.stringify({ OWNER_EMAIL: email, company }), { mode: 0o600 })
const port = await freePort()
const origin = 'http://127.0.0.1:' + port
await command(root, ['setup', '--answers', 'exports/native-open-answers.json', '--non-interactive', '--port', String(port)])
const browser = await chromium.launch()
const exchange = response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/__dev/key'

async function open(width, link, demo) {
  const entry = new URL(link)
  assert.ok(entry.origin === origin && entry.pathname === '/__dev/key', 'The CLI hands out a local owner link')
  const viewport = { width, height: 900 }
  const context = await browser.newContext({ viewport })
  try {
    const page = await context.newPage()
    const [navigation, redeemed] = await Promise.all([
      page.waitForRequest(request => request.isNavigationRequest() && request.frame() === page.mainFrame() && new URL(request.url()).pathname !== entry.pathname),
      page.waitForResponse(exchange),
      page.goto(link, { waitUntil: 'commit' }).catch(() => { throw new Error('Owner link did not open') }),
    ])
    assert.equal(redeemed.status(), 204)
    assert.equal(new URL(navigation.url()).pathname, '/app', 'The first navigation follows the native destination')
    const response = await context.request.get(origin + '/auth/session')
    assert.equal(response.status(), 200)
    const session = await response.json()
    assert.equal(session.kind, 'native')
    assert.equal(session.operator.role, 'owner')
    assert.equal(session.operator.status, 'active')
    if (!demo) assert.equal(session.operator.email, email)
    await page.waitForURL(url => url.origin === origin && url.pathname === '/app')
    await page.getByRole('heading', { name: demo ? 'Harbor & Field' : company.name, exact: true }).waitFor()
    if (demo) {
      const record = page.getByRole('link', { name: 'Your record', exact: true })
      await record.waitFor()
      assert.match(await record.getAttribute('href'), /^\/app\/people\//)
    } else {
      await page.getByText(company.about, { exact: true }).waitFor()
      await page.getByRole('link', { name: 'Move in from an employee report', exact: true }).waitFor()
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.screenshot({ path: `${evidenceDirectory}/owner-${demo ? 'demo' : 'preview'}-${width}.png` })
  } finally { await context.close() }

  const replay = await browser.newContext({ viewport })
  try {
    const page = await replay.newPage()
    const [denied] = await Promise.all([
      page.waitForResponse(exchange),
      page.goto(link).catch(() => { throw new Error('Owner replay did not reach the key page') }),
    ])
    assert.equal(denied.status(), 403)
    assert.equal((await replay.request.get(origin + '/auth/session')).status(), 401)
  } finally { await replay.close() }
}

try {
  for (const verb of ['preview', 'demo']) {
    const server = await serving(root, verb, port)
    const ownerLink = output => verb === 'demo'
      ? output.match(/^RER_OWNER_OPEN (https?:\/\/\S+)$/m)?.[1]
      : output.match(/^RER_OPEN (https?:\/\/\S+)$/m)?.[1]
    try {
      await open(1440, ownerLink(server.output()), verb === 'demo')
      await open(390, ownerLink(await command(root, [verb, '--port', String(port)])), verb === 'demo')
      console.log(`${verb}: automatic native owner destination, active owner, company content and replay refusal at 1440 and 390`)
    } finally { await server.stop() }
  }
} finally { await browser.close() }
