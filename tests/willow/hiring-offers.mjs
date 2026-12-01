// HIRING-004: the production Worker, real forms and the local mail outbox.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { PDFArray, PDFDocument, decodePDFRawStream } from 'pdf-lib'
import { file, harness } from './harness.mjs'
import { day, fixture } from './regression-fixture.mjs'
import { launchSigningBrowser } from './sign-browser.mjs'

let selfIdLink
const h = await harness({ provider: async request => {
 const mail = await request.json()
 if (mail.subject === 'Willow: voluntary self-identification invitation') {
  selfIdLink = mail.content.find(part => part.type === 'text/plain').value.match(/https:\/\/[^\s]+\/applicant-self-id\/[^\s]+/)?.[0]
 }
 return new Response(null, { status: 202 })
} })
let browser
try {
 await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Offer Test Owner' } })
 const owner = await h.signIn(h.vars.OWNER_EMAIL)
 await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
 const { api, staff, schedule, templates } = await fixture(h, owner, { names: { hr: 'Riley Morgan', managera: 'Jordan Lee' } })
 await api('employer.configure', { name: 'Willow offer journey', timezone: 'UTC', country: 'US', currency: 'USD' })
 await api('member.permissions', { member: staff.hr.member, permissions: ['people.manage', 'people.private', 'documents.private', 'pay.read', 'eeo.individual'] })
 let hr = await h.signIn('hr@example.com')
 const asHR = (path, body, status) => h.api(path, hr, body, status)
 const category = await api('category.create', { name: 'Offer letters', subjectReads: true })
 const location = await api('location.create', { name: 'Boston office', timezone: 'America/New_York' })
 const folder = await api('company.folder', { name: 'Offer templates', audience: { kind: 'everyone', id: null } })
 const pdf = await PDFDocument.create()
 pdf.addPage([612, 792])
 const source = await api('company.file', { folder: folder.id, title: 'Sales offer template', file: file('offer.pdf', await pdf.save()) })
 const fields = ['employee_name', 'job_title', 'start_date', 'manager_name', 'location', 'compensation', 'signature', 'signature'].map((kind, index) =>
  ({ signer: index === 7 ? 1 : 0, kind, page: 1, x: 0.1, y: 0.08 + index * 0.1, width: 0.7, height: 0.06 }))
 const signature = await api('signature.template', { title: 'Sales offer', source: source.versionId, category: category.id, signers: ['employee', 'hr'], fields })
 const template = (await api('signature-templates')).find(item => item.id === signature.id)
 await api('signature.template.approve', { template: signature.id, digest: template.digest, reviewed: true })
 const opening = await asHR('hiring.opening', { name: 'Account Executive', stages: ['New', 'Offer'], members: [staff.managera.member] })
 const add = async (name, contactEmail) => {
  const candidate = await asHR('hiring.candidate', { opening: opening.id, name, contactEmail, source: 'Referral' })
  return asHR('hiring.move', { application: candidate.id, revision: candidate.revision, stage: 'Offer' })
 }
 const accepted = await add('Devon Brooks', 'candidate-one@example.test')
 await asHR('hiring.selfId.invite', { application: accepted.id, phase: 'pre-offer' })
 assert.ok(selfIdLink, 'A private self-identification invitation was delivered at the mail edge')
 const selfId = await h.raw(new URL(selfIdLink).pathname, { body: { hispanic: 'no', races: ['asian'], sex: 'female' } })
 assert.equal(selfId.status, 200)
 const declined = await add('Taylor Parker', 'candidate-two@example.test')
 const applicationPath = id => '/app/hiring/applications/' + id
 const readApplication = id => asHR('hiring/applications/' + id)
 const initialProposals = (await asHR('proposals')).length
 const initialPeople = (await asHR('people')).length
 const initialPackets = (await asHR('preboarding')).length
 await h.outstanding('hr@example.com')
 await h.outstanding('managera@example.com')
 await h.setBindings({ AUTH_LOCAL: 'true', MAIL_PROVIDER: 'development' })
 hr = await h.signIn('hr@example.com', { requested: true })
 const manager = await h.signIn('managera@example.com', { requested: true })
 browser = await launchSigningBrowser()
 const hrContext = await browser.newContext({ ignoreHTTPSErrors: true })
 await hrContext.addCookies(hr.split('; ').map(pair => {
  const separator = pair.indexOf('=')
  return { name: pair.slice(0, separator), value: pair.slice(separator + 1), url: h.origin }
 }))
 const candidateContext = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 900 } })
 const hrPage = await hrContext.newPage(), candidatePage = await candidateContext.newPage()
 const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
 const fill = (page, name, value) => page.getByLabel(name, { exact: true }).fill(value)
 const select = (page, name, value) => page.getByLabel(name, { exact: true }).selectOption(value)
 const values = async button => Object.fromEntries(await button.locator('..').evaluate(form => [...new FormData(form)]))
 const download = async (page, name) => {
  const [result] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name, exact: true }).click()])
  return readFile(await result.path())
 }
 const invite = async (id, recipient) => {
  assert.equal((await hrPage.goto(h.origin + applicationPath(id))).status(), 200)
  assert.equal(new URL(hrPage.url()).pathname, applicationPath(id))
  await select(hrPage, 'Offer template', template.id)
  await select(hrPage, 'Joiner workflow', templates.joiner)
  assert.equal(await hrPage.getByLabel('Job title', { exact: true }).inputValue(), 'Account Executive')
  await fill(hrPage, 'Start date', day(7))
  await select(hrPage, 'Manager', staff.managera.person)
  await select(hrPage, 'Location', location.id)
  await select(hrPage, 'Working schedule', schedule)
  await select(hrPage, 'Pay basis', 'salary')
  await fill(hrPage, 'Pay amount', '72000')
  await fill(hrPage, 'Work email', recipient === 'candidate-one@example.test' ? 'devon@company.example.test' : 'taylor@company.example.test')
  await fill(hrPage, 'Phone', '555-0102')
  await fill(hrPage, 'Home address', '10 Example Street')
  await click(hrPage, 'Review offer PDF')
  await hrPage.waitForURL(/\/app\/hiring\/offers\/[\w-]+/)
  const offerPath = new URL(hrPage.url()).pathname
  assert.equal((await h.outbox()).filter(row => row.message.to.includes(recipient)).length, 0, 'Review has no mail side effect')
  const reviewed = await download(hrPage, 'Download offer PDF')
  const approval = hrPage.getByRole('button', { name: 'Approve and send offer', exact: true })
  await hrPage.locator('input[name=approved]').check()
  const send = await values(approval)
  await click(hrPage, 'Approve and send offer')
  await hrPage.getByText('Saved to the local outbox', { exact: false }).waitFor()
  await asHR('hiring.offer.send', send, 409)
  const messages = (await h.outbox()).filter(row => row.message.to.includes(recipient))
  assert.equal(messages.length, 1, 'Approval replay creates no additional invitation')
  assert.deepEqual(messages[0].message.to, [recipient])
  const url = new URL(messages[0].message.text.match(/https:\/\/[^\s]+/)[0])
  assert.equal(url.origin, h.origin)
  assert.ok(url.pathname.startsWith('/offer-signing/'), 'Mail links only to the candidate invitation')
  assert.deepEqual(Buffer.from(await (await h.raw(url.pathname + '?download=pdf')).arrayBuffer()), reviewed)
  return { offerPath, link: url.pathname }
 }
 const first = await invite(accepted.id, 'candidate-one@example.test')
 const second = await invite(declined.id, 'candidate-two@example.test')
 assert.equal((await h.raw(first.offerPath, { cookie: manager })).status, 403)
 assert.deepEqual((await h.api('hiring/applications/' + accepted.id, manager)).offers, [])
 assert.equal((await h.raw('/api/willow/me')).status, 401)
 await hrPage.goto(h.origin + first.offerPath)
 assert.equal(await hrPage.getByRole('button', { name: 'Review countersignature' }).count(), 0, 'HR cannot sign first')

 const invitation = await candidatePage.goto(h.origin + first.link)
 assert.equal(invitation.status(), 200)
 assert.equal(invitation.headers()['referrer-policy'], 'strict-origin')
 assert.ok(await candidatePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Candidate can sign on a phone')
 await fill(candidatePage, 'Signature name', 'Devon Brooks')
 await click(candidatePage, 'Review signature')
 const signButton = candidatePage.getByRole('button', { name: 'Sign exact document', exact: true })
 await signButton.waitFor()
 const downloaded = await download(candidatePage, 'Download exact document to sign')
 await candidatePage.locator('input[name=consent]').check()
 const replayCandidate = await values(signButton)
 assert.equal(createHash('sha256').update(downloaded).digest('hex'), replayCandidate.digest)
 assert.equal((await h.raw(second.link, { body: replayCandidate })).status, 409, 'A different invitation cannot redeem the candidate payload')
 await click(candidatePage, 'Sign exact document')
 await candidatePage.getByRole('heading', { name: 'Offer signed' }).waitFor()
 assert.equal((await h.raw(first.link, { body: replayCandidate })).status, 404)
 assert.equal((await h.raw(first.link)).status, 404)
 assert.equal((await candidateContext.cookies()).length, 0, 'No Willow account or session is created')
 assert.equal((await asHR('proposals')).length, initialProposals)

 await hrPage.goto(h.origin + first.offerPath)
 await fill(hrPage, 'Signature name', 'Riley Morgan')
 await click(hrPage, 'Review countersignature')
 const hrButton = hrPage.getByRole('button', { name: 'Countersign exact document', exact: true })
 await hrButton.waitFor()
 const countersigned = await download(hrPage, 'Download exact document to sign')
 await hrPage.locator('input[name=consent]').check()
 const replayHR = await values(hrButton)
 await click(hrPage, 'Countersign exact document')
 await hrPage.getByRole('link', { name: 'Open joiner proposal' }).waitFor()
 await asHR('hiring.offer.sign', replayHR, 409)
 const certificate = JSON.parse(await download(hrPage, 'Download signing certificate'))
 assert.deepEqual(certificate.signers.map(signature => signature.authentication), ['application-invitation', 'active-session'])
 assert.equal(certificate.sha256, createHash('sha256').update(countersigned).digest('hex'))
 assert.deepEqual(await download(hrPage, 'Download sealed PDF'), countersigned)
 assert.equal((await asHR('proposals')).length, initialProposals + 1)
 assert.equal((await asHR('people')).length, initialPeople, 'A signed offer is still a proposal')

 const signed = (await readApplication(accepted.id)).offers[0]
 const proposal = await asHR('proposals/' + signed.proposal)
 const changes = Object.fromEntries(proposal.changes.map(change => [change.field, change.to]))
 for (const [field, value] of Object.entries({ 'Legal name': 'Devon Brooks', personal_email: 'candidate-one@example.test', phone: '555-0102',
  address: '10 Example Street', 'Work email': 'devon@company.example.test', 'Job title': 'Account Executive', Manager: 'Jordan Lee',
  Location: 'Boston office', 'Start date': day(7) })) assert.equal(changes[field], value, field)
 assert.ok(!Object.keys(changes).some(field => /eeo|hispanic|race|veteran|disability/i.test(field)), 'No applicant EEO data enters the proposal')
 await hrPage.getByRole('link', { name: 'Open joiner proposal' }).click()
 await click(hrPage, 'Approve and run this plan')
 await hrPage.getByRole('link', { name: 'Open filed offer' }).waitFor()
 const finalized = await asHR('proposals/' + proposal.id)
 await asHR('proposal.decide', { proposal: proposal.id, decision: 'approve' }, 409)
 assert.equal((await readApplication(accepted.id)).closure.outcome, 'hired')
 assert.deepEqual((await asHR('eeo/applicants/' + accepted.id)).current.races, ['asian'], 'Actual applicant answers stay in separate compliance custody')
 const employee = await asHR('people/' + finalized.receipt.result.person)
 const versions = employee.documents.filter(document => document.categoryId === category.id).flatMap(document => document.versions)
 assert.equal(versions.length, 1, 'Exactly one offer PDF is filed')
 assert.equal(versions[0].id, finalized.receipt.filedOffer.version)
 const filedPath = '/app/files/document/' + versions[0].id
 const filed = await h.raw(filedPath, { cookie: hr })
 assert.equal(filed.status, 200)
 assert.deepEqual(Buffer.from(await filed.arrayBuffer()), countersigned)
 assert.equal((await h.raw(filedPath, { cookie: manager })).status, 404, 'The manager cannot access the restricted category')
 const sealed = await PDFDocument.load(countersigned)
 const contents = sealed.getPage(0).node.Contents()
 const streams = contents instanceof PDFArray ? Array.from({length: contents.size()}, (_, i) => sealed.context.lookup(contents.get(i))) : [contents]
 const operators = streams.map(stream => Buffer.from(decodePDFRawStream(stream).decode()).toString()).join('\n')
 for (const text of ['Devon Brooks', 'Riley Morgan', 'Account Executive', day(7), 'Jordan Lee', 'Boston office', 'USD 72000.00 salary']) {
  const matches = operators.split(Buffer.from(text).toString('hex').toUpperCase()).length - 1
  assert.equal(matches, text === 'Devon Brooks' ? 2 : 1, 'Sealed PDF contains ' + text)
 }

 await candidatePage.goto(h.origin + second.link)
 const declineButton = candidatePage.getByRole('button', { name: 'Decline offer', exact: true })
 const replayDecline = await values(declineButton)
 await click(candidatePage, 'Decline offer')
 await candidatePage.getByRole('heading', { name: 'Offer declined' }).waitFor()
 assert.equal((await h.raw(second.link, { body: replayDecline })).status, 404)
 const rejected = await readApplication(declined.id)
 assert.equal(rejected.offers[0].state, 'declined')
 assert.equal(rejected.closure, null)
 assert.equal(rejected.offers[0].proposal, null)
 assert.equal((await asHR('proposals')).length, initialProposals + 1)
 assert.equal((await asHR('people')).length, initialPeople + 1)
 assert.equal((await asHR('preboarding')).length, initialPackets)
 console.log('HIRING-004 PASS: local-outbox invitation, phone signature, HR countersignature, one reviewed joiner, one sealed filing, replay and decline')
} catch (error) {
 // Browser diagnostics can contain the invitation URL. Keep its bearer out of logs.
 throw new Error(String(error.stack ?? error).replace(/\/(offer-signing|applicant-self-id)\/[a-f0-9]{64}/g, '/$1/[redacted]'))
} finally {
 await browser?.close()
 await h.close()
}
