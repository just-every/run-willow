// SECURITY-002: Chrome generates real WebAuthn responses with a virtual FIDO2
// authenticator. Enrollment, permission checks and the files run on the Worker.
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { file, harness } from './harness.mjs'
import { fixture, today } from './regression-fixture.mjs'

const h = await harness({ hostname: 'localhost' })
let browser
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  assert.equal((await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
  const { staff, api, document } = await fixture(h, owner)
  const person = staff.employee.person
  const category = await api('category.create', { name: 'Payroll member contract', subjectReads: true })
  const payrollDoc = await api('document.add', {
    person: staff.payroll.person, category: category.id, title: 'Payroll member contract',
    file: file('payroll.txt', 'PAYROLL-MEMBER-CONTRACT'),
  })
  const record = `/app/people/${person}?asOf=${today}`
  const filePath = version => `/app/files/document/${version}?download=1`

  const permissions = {}
  for (const role of ['hr', 'payroll']) permissions[role] = (await h.api('me', staff[role].cookie)).permissions
  assert.equal((await h.api('setting-areas/sign-in', owner)).privilegedPasskeysRequired, false)
  assert.equal((await h.api('passkeys.configure', staff.hr.cookie, { required: 'yes' }, 403)).error, 'owner_required')

  browser = await chromium.launch({ executablePath: process.env.WILLOW_CHROMIUM_PATH })
  const setCookies = (context, cookie) => context.addCookies(cookie.split('; ').map(pair => {
    const split = pair.indexOf('=')
    return { name: pair.slice(0, split), value: pair.slice(split + 1), url: h.origin }
  }))
  const contextFor = async cookie => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true })
    await setCookies(context, cookie)
    return context
  }
  const ownerContext = await contextFor(owner), ownerPage = await ownerContext.newPage()
  await ownerPage.goto(h.origin + '/app/settings/sign-in')
  await ownerPage.getByLabel('Require passkeys for HR and payroll').selectOption('yes')
  await ownerPage.getByRole('button', { name: 'Save sign-in policy' }).click()
  await ownerPage.getByRole('cell', { name: 'Required', exact: true }).waitFor()
  assert.equal((await h.api('setting-areas/sign-in', owner)).privilegedPasskeysRequired, true)

  const employee = await h.signIn('employee@example.com')
  assert.equal((await h.api('me', employee)).id, staff.employee.member)
  assert.equal((await h.raw(filePath(document.version), { cookie: employee })).status, 200)
  for (const role of ['hr', 'payroll']) assert.equal((await h.api('me', staff[role].cookie, undefined, 403)).error, 'passkey_required')

  const verifiedSessions = {}
  const authenticatedCookies = async context => (await context.cookies(h.origin)).map(({ name, value }) => `${name}=${value}`).join('; ')
  for (const [role, allowedFile, contents] of [
    ['hr', document.version, 'RESTORED-CONTRACT'],
    ['payroll', payrollDoc.version, 'PAYROLL-MEMBER-CONTRACT'],
  ]) {
    const firstFactor = await h.signIn(`${role}@example.com`)
    const download = filePath(allowedFile)
    for (const [path, method] of [[record, 'GET'], [download, 'GET'], [download, 'HEAD']]) {
      const blocked = await h.raw(path, { cookie: firstFactor, method })
      assert.equal(blocked.status, 303)
      const location = new URL(blocked.headers.get('location'), h.origin)
      assert.equal(location.pathname, '/auth/passkey')
      assert.equal(location.searchParams.get('returnTo'), path)
      assert.equal(blocked.headers.get('content-disposition'), null)
    }
    assert.equal((await h.api(`people/${person}`, firstFactor, undefined, 403)).error, 'passkey_required')
    assert.equal((await h.api('person.update', firstFactor, { person }, 403)).error, 'passkey_required')
    assert.equal((await h.raw('/auth/session', { cookie: firstFactor })).status, 403)
    assert.equal((await h.raw('/agents/api/approvals', { cookie: firstFactor })).status, 403)
    const wrongOrigin = await fetch(h.origin + '/auth/passkey/options', {
      method: 'POST', headers: { cookie: firstFactor, origin: 'https://example.test' },
    })
    assert.equal(wrongOrigin.status, 403)

    const context = await contextFor(firstFactor)
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    } })
    await page.goto(h.origin + record)
    const complete = async button => {
      const finished = page.waitForResponse(response => new URL(response.url()).pathname === '/auth/passkey/verify')
      await page.getByRole('button', { name: button }).click()
      const response = await finished
      if (response.status() !== 200) assert.fail(`${button}: ${response.status()} ${await response.text()}`)
      return response.request().postDataJSON()
    }
    await complete('Create a passkey')
    await page.getByRole('heading', { name: 'Verify your passkey' }).waitFor()
    assert.equal((await h.api('me', firstFactor, undefined, 403)).error, 'passkey_required')
    const assertion = await complete('Verify your passkey')
    await page.waitForURL(h.origin + record)
    assert.equal(await page.getByRole('heading', { name: 'employee', exact: true }).count(), 1)

    const verified = await authenticatedCookies(context)
    assert.deepEqual((await h.api('me', verified)).permissions, permissions[role])
    const profile = await h.api(`people/${person}`, verified)
    if (role === 'hr') {
      assert.equal(profile.private.phone, 'PRIVATE-employee')
      assert.equal(profile.pay, undefined)
      await h.api('payroll', verified, undefined, 403)
    } else {
      assert.equal(profile.private, undefined)
      assert.ok(profile.pay)
      assert.equal((await h.raw(filePath(document.version), { cookie: verified })).status, 404)
    }
    assert.equal(await (await h.raw(download, { cookie: verified })).text(), contents)

    // The old bearer alone stays blocked even after the legitimate browser
    // completes its challenge. The assertion and the proof cannot move sessions.
    assert.equal((await h.api('me', firstFactor, undefined, 403)).error, 'passkey_required')
    const replay = await h.raw('/auth/passkey/verify', { cookie: firstFactor, body: assertion })
    assert.equal(replay.status, 409)
    assert.equal((await replay.json()).error, 'passkey_challenge_expired')
    const next = await h.signIn(`${role}@example.com`, { ip: '127.0.0.2' })
    const proof = verified.split('; ').find(pair => pair.startsWith('__Host-willow_passkey='))
    assert.ok(proof)
    assert.equal((await h.api('me', `${next}; ${proof}`, undefined, 403)).error, 'passkey_required')
    assert.equal((await h.raw('/auth/signout', { cookie: verified, body: {} })).status, 204)
    await h.api('me', verified, undefined, 401)
    assert.equal((await h.api('me', next, undefined, 403)).error, 'passkey_required')
    await setCookies(context, next)
    await page.goto(h.origin + record)
    await page.getByRole('heading', { name: 'Verify your passkey' }).waitFor()
    await complete('Verify your passkey')
    await page.waitForURL(h.origin + record)
    verifiedSessions[role] = await authenticatedCookies(context)
    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId })
    await context.close()
  }

  const { passkeyEnrollments } = await h.api('setting-areas/sign-in', owner)
  const enrollment = passkeyEnrollments.find(row => row.member === staff.hr.member)
  const reset = { member: enrollment.member, enrolledAt: enrollment.enrolledAt, reason: 'lost' }
  assert.equal((await h.api('passkeys.reset', verifiedSessions.hr, reset, 403)).error, 'owner_required')
  assert.equal((await h.api('passkeys.reset', owner, { ...reset, member: (await h.api('me', owner)).id }, 403)).error, 'owner_passkey_reset')
  const outstanding = await h.outstanding('hr@example.com')
  await ownerPage.reload()
  const target = ownerPage.locator('details').filter({ hasText: 'hr@example.com' })
  await target.locator('summary').click()
  await target.getByLabel('Reset reason').selectOption('lost')
  await target.getByRole('button', { name: 'Reset passkey' }).click()
  await target.waitFor({ state: 'detached' })
  assert.equal((await h.api('setting-areas/sign-in', owner)).privilegedPasskeysRequired, true)
  assert.equal((await h.api('passkeys.reset', owner, reset, 409)).error, 'passkey_enrollment_changed')
  await h.api('me', verifiedSessions.hr, undefined, 401)
  assert.notEqual((await h.raw('/auth/confirm', { body: { token: outstanding } })).status, 303)
  assert.equal((await h.api('me', verifiedSessions.payroll)).id, staff.payroll.member)
  const audit = (await h.api('audit', owner)).find(entry => entry.action === 'passkeys.reset')
  assert.equal(audit.actor, (await h.api('me', owner)).id)
  assert.equal(audit.subject, staff.hr.member)
  assert.deepEqual(JSON.parse(audit.detail), { reason: 'lost' })
  const fresh = await h.signIn('hr@example.com', { ip: '127.0.0.3' })
  const freshContext = await contextFor(fresh)
  const freshPage = await freshContext.newPage()
  await freshPage.goto(h.origin + record)
  await freshPage.getByRole('heading', { name: 'Create a passkey' }).waitFor()
  assert.equal((await h.api('me', fresh, undefined, 403)).error, 'passkey_required')
  console.log('SECURITY-002 passed: real browser enrollment, per-session verification and owner reset, with access ceilings intact')
} finally {
  try { await browser?.close() } finally { await h.close() }
}
