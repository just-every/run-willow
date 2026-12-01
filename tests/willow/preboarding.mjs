// FLOW-003 through the built Worker, with invitation mail captured at the local provider edge.
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { fixture, day } from './regression-fixture.mjs'

async function submitOnPhone(origin, path, details) {
  const { chromium } = await import('@playwright/test')
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true, isMobile: true, hasTouch: true })
    // Keep the bearer URL out of Playwright's error diagnostics.
    try {
      const opened = await page.goto(origin + path)
      assert.equal(opened.status(), 200)
      assert.ok(await page.locator('main').evaluate(main => main.scrollWidth <= main.clientWidth))
      await page.getByLabel('Phone', { exact: true }).fill(details.phone)
      await page.getByLabel('Emergency contact', { exact: true }).fill(details.emergency_contact)
      const [posted] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'POST'),
        page.getByRole('button', { name: 'Send contact details for review' }).click(),
      ])
      assert.equal(posted.status(), 303)
      await page.getByText('Ready for HR review', { exact: true }).waitFor()
    } catch {
      assert.fail('The hire could not complete the contact form at phone width')
    }
  } finally {
    await browser.close()
  }
}

const mail = new Map()
const h = await harness({ provider: async request => {
  const message = await request.json()
  if (message.subject === 'Willow: your preboarding packet') {
    const link = message.content[0].value.match(/https?:[^\s"<>]+\/preboarding\/[A-Za-z0-9_-]+/)?.[0]
    assert.ok(link, 'the packet email contains an invitation')
    for (const recipient of message.personalizations.flatMap(row => row.to)) {
      mail.set(recipient.email, new URL(link).pathname)
    }
  }
  return new Response(null, { status: 202 })
}})

try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Olive Owner' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const { staff, templates, schedule, api } = await fixture(h, owner)
  const hr = (path, body, status) => h.api(path, staff.hr.cookie, body, status)
  const types = 'preboarding/packet-types'
  const packetPage = '/app/preboarding'
  const define = { role: 'Warehouse lead', workState: 'WA', requiredFields: ['phone', 'emergency_contact'] }

  const saved = await h.submit('preboarding.packetType', staff.hr.cookie, define, packetPage)
  assert.equal(saved.pathname, packetPage)
  const warehouse = (await hr(types)).find(type => type.role === define.role)
  assert.deepEqual(warehouse.requiredFields, define.requiredFields)
  const support = await hr('preboarding.packetType', { role: 'Support specialist', workState: 'OR', requiredFields: ['address'] })
  const overview = await (await h.raw(packetPage, { cookie: staff.hr.cookie })).text()
  assert.ok(overview.includes('Warehouse lead · WA') && overview.includes('Support specialist · OR'))

  async function invite(name, email, packetType) {
    const redirected = await h.submit('preboarding.send', staff.hr.cookie, { name, email, packetType }, packetPage)
    assert.equal(redirected.pathname, packetPage)
    const row = (await hr('preboarding')).find(packet => packet.name === name)
    assert.equal(row.delivery.status, 'accepted')
    const path = mail.get(email)
    assert.ok(path && !JSON.stringify(row).includes(path), 'only the mailbox receives the bearer link')
    return { id: row.id, path }
  }

  const first = await invite('Avery Warehouse', 'avery-personal@example.com', warehouse.id)
  const second = await invite('Brook Support', 'brook-personal@example.com', support.id)
  await hr('preboarding.packetType', { ...define, requiredFields: ['personal_email'] })

  async function portal(path, body, status = 200) {
    const response = body === undefined
      ? await fetch(h.origin + path, { headers: { accept: 'application/json', connection: 'close' } })
      : await h.raw(path, { body })
    assert.equal(response.status, status)
    return response.json()
  }
  const firstPage = await (await h.raw(first.path)).text()
  const secondPage = await (await h.raw(second.path)).text()
  assert.ok(firstPage.includes('name="phone"') && firstPage.includes('name="emergency_contact"') && !firstPage.includes('name="address"'))
  assert.ok(secondPage.includes('name="address"') && !secondPage.includes('name="phone"'))
  assert.deepEqual((await portal(first.path)).contacts.requiredFields, define.requiredFields, 'sending pins the requirements')
  assert.deepEqual((await portal(second.path)).contacts.requiredFields, ['address'])
  assert.equal((await h.raw('/api/willow/people')).status, 401)

  const original = { step: 'contacts', phone: '206-555-0111', emergency_contact: 'First emergency contact' }
  const approved = { step: 'contacts', phone: '206-555-0122', emergency_contact: 'Corrected emergency contact' }
  await portal(first.path, { step: 'contacts', phone: original.phone }, 400)
  await portal(first.path, { ...original, address: 'Unrequested address' }, 400)
  if (process.env.WILLOW_PREBOARDING_BROWSER === '1') {
    await submitOnPhone(h.origin, first.path, original)
  } else {
    const posted = await h.raw(first.path, { form: new URLSearchParams(original) })
    assert.equal(posted.status, 303, 'the hire can submit the native form')
  }
  await portal(second.path, { step: 'contacts', address: '700 Fictional Lane' })
  assert.deepEqual((await portal(first.path)).contacts.details, { phone: original.phone, emergency_contact: original.emergency_contact })
  assert.deepEqual((await portal(second.path)).contacts.details, { address: '700 Fictional Lane' })

  const reviewPath = `preboarding/${first.id}`
  const reviewPage = `/app/${reviewPath}`
  const review = await hr(reviewPath)
  assert.equal(review.status, 'submitted')
  assert.equal(review.details.phone, original.phone)
  const reviewer = await (await h.raw(reviewPage, { cookie: staff.hr.cookie })).text()
  assert.ok(reviewer.includes(original.phone) && reviewer.includes('Approve contact details'))
  await h.api(reviewPath, staff.managera.cookie, undefined, 403)
  await api('member.permissions', { member: staff.managerb.member, permissions: ['people.manage'] })
  const senderOnly = await h.signIn('managerb@example.com')
  await h.api(reviewPath, senderOnly, undefined, 403)
  await h.api('preboarding.contacts.decide', senderOnly, { packet: first.id, revision: review.revision, decision: 'approve' }, 403)
  assert.ok(!JSON.stringify(await h.api('preboarding', senderOnly)).includes(original.phone))

  const joiner = { template: templates.joiner, legalName: 'Avery Warehouse', workEmail: 'avery-work@example.com',
    startDate: day(0), employmentType: 'full_time', jobTitle: define.role, scheduleId: schedule, preboardingPacket: first.id }
  assert.equal((await hr('joiner.start', joiner, 409)).error, 'preboarding_details_need_approval')
  assert.deepEqual(await hr('people?q=Avery+Warehouse'), [], 'review precedes employee creation')

  await hr('preboarding.contacts.decide', { packet: first.id, revision: review.revision, decision: 'return', correction: 'Please check the phone number.' })
  assert.equal((await portal(first.path)).contacts.correction, 'Please check the phone number.')
  await portal(first.path, approved)
  assert.equal((await hr('preboarding.contacts.decide', { packet: first.id, revision: review.revision, decision: 'approve' }, 409)).error, 'stale')
  const corrected = await hr(reviewPath)
  const confirmed = await h.submit('preboarding.contacts.decide', staff.hr.cookie, {
    packet: first.id, revision: String(corrected.revision), decision: 'approve',
  }, reviewPage)
  assert.equal(confirmed.pathname, reviewPage)
  assert.equal((await hr(reviewPath)).status, 'approved')
  await portal(first.path, original, 409)
  assert.equal((await hr('joiner.start', { ...joiner, address: 'Unapproved override' }, 409)).error, 'preboarding_details_already_approved')

  const ready = await (await h.raw(`/app/people?preboarding=${first.id}`, { cookie: staff.hr.cookie })).text()
  assert.ok(ready.includes('Avery Warehouse') && ready.includes('selected') && !ready.includes(approved.phone))
  const started = await h.submit('joiner.start', staff.hr.cookie, joiner, '/app/cases/{id}')
  assert.ok(/^\/app\/cases\/[\w-]+$/.test(started.pathname))
  const opened = await hr(started.pathname.replace('/app/', ''))
  const employee = await hr(`people/${opened.person.id}`)
  assert.deepEqual(employee.private, {
    personal_email: null, phone: approved.phone, address: null,
    date_of_birth: null, emergency_contact: approved.emergency_contact,
  })
  await portal(first.path, undefined, 404)
  await hr('joiner.start', { ...joiner, workEmail: 'duplicate@example.com' }, 409)
  assert.ok(!JSON.stringify(await api('audit')).includes(approved.phone))

  await hr('preboarding.withdraw', { packet: second.id })
  await portal(second.path, undefined, 404)
  await portal(second.path, { step: 'contacts', address: '710 Fictional Lane' }, 404)
  assert.equal((await h.raw(second.path)).status, 404)
  await hr('joiner.start', { ...joiner, legalName: 'Brook Support', workEmail: 'brook-work@example.com', preboardingPacket: second.id }, 409)
  assert.deepEqual(await hr('people?q=Brook+Support'), [])

  await api('retention.adopt', { version: (await api('retention')).tableVersion })
  const hiredPreview = await api(`erasure/preview?person=${opened.person.id}`)
  assert.ok(hiredPreview.blockers.some(blocker => blocker.kind === 'state_unconfirmed' && blocker.ref === 'WA'))
  await api('erasure.request', { preboarding: second.id, source: 'own_request', receivedOn: day(0) })
  const unconfirmed = await api(`erasure/preview?preboarding=${second.id}`)
  assert.deepEqual(unconfirmed.states, ['OR'])
  assert.ok(unconfirmed.blockers.some(blocker => blocker.kind === 'state_unconfirmed' && blocker.ref === 'OR'))
  await api('retention.state', { state: 'OR', decision: 'longer', class: 'personnel', years: 4, citation: 'Synthetic state rule for test' })
  const preview = await api(`erasure/preview?preboarding=${second.id}`)
  const retainedContacts = preview.items.find(item => item.id === 'preboard_contacts')
  assert.equal(retainedContacts.rows, 1)
  assert.equal(retainedContacts.disposition, 'retained')
  const expires = (await hr('preboarding')).find(packet => packet.id === second.id).expiresOn
  const expiryYear = Number(expires.slice(0, 4)) + 4
  assert.equal(retainedContacts.expiry, `${expiryYear}${expires.slice(4)}`)
  assert.ok(!JSON.stringify(preview).includes('700 Fictional Lane'))
  await api('erasure.confirm', { preboarding: second.id, digest: preview.digest })
  await hr(`preboarding/${second.id}`, undefined, 404)

  console.log('FLOW-003 role and state packets, contact review, promotion, withdrawal and retention: passed')
} finally {
  await h.close()
}
