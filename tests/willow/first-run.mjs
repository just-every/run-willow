import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { command, serving } from './cli.mjs'
import { freePort } from './harness.mjs'

const company = {
  name: 'Harbour Freight Co', timeZone: 'Australia/Sydney', locale: 'en-AU', currency: 'AUD',
  about: 'We coordinate freight across Sydney Harbour.',
}
const scratch = await mkdtemp(join(homedir(), 'willow-first-run-'))
const root = join(scratch, 'seed')
let server, browser

try {
  execFileSync('git', ['clone', '--quiet', process.cwd(), root])
  await command(root, ['install'])
  await mkdir(join(root, 'exports'))
  await writeFile(join(root, 'exports/answers.json'), JSON.stringify({ OWNER_EMAIL: 'owner@example.com', company }), { mode: 0o600 })
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  await command(root, ['setup', '--answers', 'exports/answers.json', '--non-interactive', '--port', String(port)])
  server = await serving(root, 'dev', port)

  const lobby = await (await fetch(origin)).text()
  assert.ok(lobby.includes(company.name), 'The signed-out sign-in shows the company name')
  assert.ok(!lobby.includes(company.about), 'The sign-in keeps the staff announcement private')
  for (const query of ['', '?raw', '?import']) {
    const response = await fetch(`${origin}/src/first-run.json${query}`)
    assert.ok(!(await response.text()).includes(company.about), 'Vite keeps the staff manifest private')
  }

  browser = await chromium.launch()
  const page = await browser.newPage()
  try {
    await page.goto(server.open())
    await page.waitForURL(url => url.pathname === '/app')
    await page.getByRole('heading', { name: company.name, exact: true }).waitFor()
    await page.getByRole('heading', { name: 'About our company', exact: true }).waitFor()
    await page.getByText(company.about, { exact: true }).waitFor()
  } catch {
    throw new Error('The private owner sign-in must open the company home with its first announcement.')
  }
  console.log('WIL-01 first content: branded sign-in, private manifest and staff announcement on the owner home')
} finally {
  if (browser) await browser.close()
  try {
    if (server) await server.stop()
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
