import { signingRestoreSource,signingRestoreProof } from './sign-restore.mjs'
import { signatureTemplateProof } from './sign-templates.mjs'
// Actual CLI export/import and ordinary email links; no SQL or dev identities.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { command } from './cli.mjs'
import { freePort, harness } from './harness.mjs'
import { fixture, day } from './regression-fixture.mjs'
import { readArchive } from '@runeditrun/rer/modules/portability'
import { enabledArchive } from './restore-archive-fixture.mjs'
import { publishTemplate } from './publish-template.mjs'
import { pathToFileURL } from 'node:url'
import { download, federalW4 } from './federal-w4.mjs'
const work = await mkdtemp(join(tmpdir(), 'willow-restore-access-'))
const source = join(work, 'source'), target = join(work, 'target')
const company = { name: 'Alder & Fern Studio', timeZone: 'UTC', locale: 'en-NZ', currency: 'NZD', about: 'A landscape design studio.' }
let origin, restored
let server, destination, browser
const modelBindings = { OKTA_ORG_URL:'https://synthetic-willow-16803.okta.com',OKTA_API_TOKEN:'synthetic-willow-16804', MODELS_ENDPOINT: 'https://api.openai.com/v1/chat/completions', MODELS_KEY: 'synthetic-willow-16800' }
let sourceNotices = 0, restoredNotices = 0, modelCalls = 0
let preboardingLink
let candidateMailCalls = 0
const questionCanary='synthetic-willow-'+randomUUID(), providerCanary='synthetic-willow-'+randomUUID()
const provider = side => async request => {
  if (new URL(request.url).hostname === 'api.sendgrid.com') {
    const body = await request.json()
    if (body.subject === 'Willow: an update is ready') { if (side === 'source') sourceNotices++; else restoredNotices++ }
    if (body.subject === 'Willow: your preboarding packet') {
      assert.equal(side, 'source', 'restore does not resend preboarding mail')
      const link = body.content[0].value.match(/https?:[^\s"<>]+\/preboarding\/[A-Za-z0-9_-]+/)
      assert.ok(link, 'the personal mailbox received the invitation')
      preboardingLink = new URL(link[0]).pathname
    }
    if (body.subject === 'Update on Archive review') {
      candidateMailCalls++
      return new Response(null, { status: 400 })
    }
    return new Response(null, { status: 202 })
  }
  if(new URL(request.url).hostname==='synthetic-willow-16100.example.com')return new Response(null,{status:204})
  assert.equal(side,'source','No model call is authorized during restore')
  modelCalls++
  const body=await request.json(),context=JSON.parse(body.messages[1].content)
  const value=context.policies?{claims:[{text:context.policies[0].summary,quote:context.policies[0].summary,sourceId:context.policies[0].id}],needsHr:true}:context
  return Response.json({id:'synthetic-willow-16802',unusedProviderContent:providerCanary,choices:[{message:{content:JSON.stringify(value)}}]})
}
const request = (base, path, cookie, body) => fetch(base + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual', headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { origin: base, 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
const apiAt = base => async (path, cookie, body, status = 200) => { const r = await request(base, `/api/willow/${path}`, cookie, body); const text = await r.text(); assert.equal(r.status, status, `${path}: ${r.status} ${text.slice(0, 200)}`); return JSON.parse(text) }
async function archiveTimesheet(api, worker, manager) {
  await api('time.punch', worker, { kind: 'clock-in' })
  const { sheet } = (await api('time', worker)).clock
  const path = `time/sheets/${sheet}`
  for (const kind of ['start-break', 'end-break', 'clock-out']) {
    const { revision } = await api(path, worker)
    await api('time.punch', worker, { kind, sheet, revision })
  }
  const draft = await api(path, worker)
  const submitted = await api('time.submit', worker, { sheet, revision: draft.revision, finalShift: true })
  assert.equal(submitted.workedMs, draft.workedMs)
  const { revision } = await api(path, manager)
  await api('time.approve', manager, { sheet, revision })
  return await api(path, worker)
}

const timesheetRow = (items, sheet) => items.find(item => item.table === 'wl_timesheets' && item.row.id === sheet.id)?.row

async function clone(path) {
  execFileSync('git', ['clone', '--quiet', process.cwd(), path])
  execFileSync('git', ['config','user.name','Run Edit Run fleet'],{cwd:path})
  execFileSync('git', ['config','user.email',['fleet','runeditrun.com'].join('@')],{cwd:path})
  // The root verifies the final committed SHA; this focused proof also runs before commit.
  const changed = new Set([
    ...execFileSync('git', ['diff', '--name-only', 'HEAD'], { encoding: 'utf8' }).trim().split('\n'),
    ...execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' }).trim().split('\n'),
  ].filter(Boolean))
  for (const name of changed) {
    try { await mkdir(dirname(join(path, name)), { recursive: true }); await copyFile(name, join(path, name)) }
    catch (error) { if (error.code !== 'ENOENT') throw error; await rm(join(path,name),{force:true}) }
  }
  await command(path, ['install'])
}
async function setup(path, companyAnswers) {
  await mkdir(join(path, 'exports'), { recursive: true })
  await writeFile(join(path, 'exports/answers.json'), JSON.stringify({ OWNER_EMAIL: 'owner@example.com', company: companyAnswers }), { mode: 0o600 })
  // A future fixed port can already be occupied by an earlier HTTP client's
  // ephemeral connection, including TIME_WAIT with no listening process.
  // Ask the OS immediately before setup, rather than claiming both ports early.
  const port = await freePort()
  await command(path, ['setup', '--answers', 'exports/answers.json', '--non-interactive', '--port', String(port)])
  return port
}
async function confirm(base, cookie) {
  const r = await fetch(`${base}/setup`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes' }); assert.equal(r.status, 303)
}

async function archiveCustomFields(api, owner, person) {
  const common = { classification: 'general', effectiveFrom: day(-80), required: false, employeeRead: true, managerRead: false, retired: false }
  const definitions = [
    { key: 'archive_text', label: 'Recovery note', type: 'text', validation: { minLength: 1, maxLength: 200 } },
    { key: 'archive_number', label: 'Exact recovery amount', type: 'number', validation: { min: '0', max: '10000000000000000' } },
    { key: 'archive_date', label: 'Recovery date', type: 'date', validation: { min: day(-100), max: day(100) } },
    { key: 'archive_boolean', label: 'Recovery acknowledgement', type: 'boolean', validation: {} },
    { key: 'archive_select', label: 'Recovery credential', type: 'select', validation: { options: [{ value: 'paper', label: 'Paper' }, { value: 'badge', label: 'Badge' }] } },
  ].map(definition => ({ ...common, ...definition }))
  const created = []
  for (const definition of definitions) created.push(await api('customField.define', owner, { definition }))
  const values = { archive_text: 'ARCHIVE-ORIGINAL', archive_number: '9007199254740993.125', archive_date: day(-30), archive_boolean: true, archive_select: 'paper' }
  await api('customField.write', owner, { person, effectiveFrom: day(-70), values })
  const corrected = { archive_text: 'ARCHIVE-CORRECTED', archive_number: '9007199254740993.375', archive_date: day(-15), archive_boolean: false, archive_select: 'badge' }
  await api('customField.write', owner, { person, effectiveFrom: day(-70), values: corrected })
  const revised = { ...definitions[4], id: created[4].id, effectiveFrom: day(-60), label: 'Recovery credential format',
    validation: { options: [{ value: 'badge', label: 'Physical badge' }, { value: 'digital', label: 'Digital credential' }] } }
  const revisedSchema = await api('customField.define', owner, { definition: revised })
  await api('customField.write', owner, { person, effectiveFrom: day(-50), values: { archive_select: 'digital' } })
  await api('customField.write', owner, { person, effectiveFrom: day(-40), values: { archive_text: null } })
  const retiredSchema = await api('customField.define', owner, { definition: { ...revised, effectiveFrom: day(-20), retired: true } })
  const snapshots = []
  for (const asOf of [day(-65), day(-35), day(0)]) {
    snapshots.push((await api(`people/${person}?asOf=${asOf}`, owner)).customFields)
  }
  const current = snapshots.at(-1)
  assert.equal(current.fields.length, definitions.length, 'DATA-001: the recovery fixture contains every custom field type')
  for (const [index, definition] of definitions.entries()) {
    const field = current.fields.find(field => field.id === created[index].id)
    assert.equal(field.definition.type, definition.type)
    const original = field.history.find(row => row.value === values[definition.key])
    const correction = field.history.find(row => row.correctsId === original?.id)
    assert.ok(original && correction, 'DATA-001: native same-date correction retains its original revision')
    assert.equal(correction.value, corrected[definition.key])
    assert.equal(correction.definitionVersionId, created[index].versionId)
    assert.equal(correction.effectiveFrom, original.effectiveFrom)
  }
  const selected = current.fields.find(field => field.id === created[4].id)
  assert.equal(selected.value, 'digital')
  assert.equal(selected.definition.retired, true, 'DATA-001: retired definitions retain readable values and history')
  assert.deepEqual(selected.definitions.map(definition => definition.id), [retiredSchema.versionId, revisedSchema.versionId, created[4].versionId])
  assert.equal(selected.history[0].definitionVersionId, revisedSchema.versionId)
  assert.equal(current.fields.find(field => field.id === created[1].id).value, corrected.archive_number, 'DATA-001: exact decimal survives the native value path')
  assert.equal(current.fields.find(field => field.id === created[3].id).value, false)
  assert.equal(current.fields.find(field => field.id === created[0].id).value, null)
  assert.equal(snapshots[0].fields.find(field => field.id === selected.id).value, 'badge')
  assert.equal(snapshots[0].fields.find(field => field.id === selected.id).definition.definitionVersionId, created[4].versionId)
  return snapshots
}

try {
  await clone(source); const sourcePort = await setup(source, company)
  server = await harness({persistTo:join(source,'.wrangler/state'),port:sourcePort,bindings:modelBindings,provider:provider('source')})
  origin=server.origin
  const owner = await server.signIn('owner@example.com')
  const api = apiAt(origin)
  assert.equal((await server.raw('/app', { cookie: owner })).status, 200, 'WIL-01: company setup opens the home for the designated owner')
  assert.deepEqual((await api('settings', owner)).employer, { name: company.name, timezone: company.timeZone, country: 'NZ', currency: company.currency })
  await api('company', undefined, undefined, 401)
  const initialAnnouncement = (await api('company', owner)).announcements.find(row => row.body === company.about)
  assert.ok(initialAnnouncement, 'WIL-01: company setup publishes the supplied announcement')
  const f = await fixture({ api, signIn: (email,options) => server.signIn(email,options) }, owner)
  const { staff: s } = f
  const packetType = await api('preboarding.packetType', s.hr.cookie, { role: 'Warehouse lead', workState: 'WA', requiredFields: ['phone'] })
  const packet = await api('preboarding.send', s.hr.cookie, { name: 'Preboarding Restore', email: 'preboarding@example.com', packetType: packetType.id })
  assert.equal(packet.delivery.status, 'accepted')
  assert.ok(preboardingLink)
  assert.equal((await server.raw(preboardingLink, { body: { step: 'contacts', phone: '206-555-0160' } })).status, 200)
  const reviewBefore = await api(`preboarding/${packet.id}`, s.hr.cookie)
  await api('preboarding.contacts.decide', s.hr.cookie, { packet: packet.id, revision: reviewBefore.revision, decision: 'return', correction: 'Please confirm your area code.' })
  const contactBefore = await api(`preboarding/${packet.id}`, s.hr.cookie)
  const packetTypesBefore = await api('preboarding/packet-types', s.hr.cookie)
  const hourly = await f.join('archive-hourly', { payBasis: 'hourly', payAmount: '28.30', managerPersonId: s.managera.person })
  await api('access.give', owner, { person: hourly.person })
  const sourceHourly = await server.signIn('archive-hourly@example.com', { requested: true })
  const approvedSheet = await archiveTimesheet(api, sourceHourly, s.managera.cookie)
  const w4 = await federalW4(server, {
    owner, payroll: s.payroll.cookie, manager: s.managera.cookie, other: s.hr.cookie,
    managerPerson: s.managera.person, today: day(0), nextDay: day(1),
  })
  const w4Before = await api(`tax-forms/${w4.case}`, w4.employee)
  const w4Pdfs = await Promise.all(w4Before.versions.map(row => download(server, row.pdf, w4.employee)))
  const emailOpening = await api('hiring.opening', owner, { name: 'Archive review', stages: ['New', 'Rejected'], members: [s.hr.member] })
  const candidate = await api('hiring.candidate', s.hr.cookie, {
    opening: emailOpening.id, name: 'Robin Fields', contactEmail: 'robin@example.test', source: 'Referral',
  })
  const candidatePath = `hiring/applications/${candidate.id}`
  const templatePath = 'hiring/email-templates'
  const template = (await api(templatePath, owner)).find(row => row.kind === 'rejection')
  await api('hiring.email.template.save', owner, {
    kind: template.kind, revision: template.revision, subject: 'Update on {{opening_name}}', body: 'Hello {{candidate_name}},\n\nThank you for applying.',
  })
  const candidatePreview = (await api(`${candidatePath}?email=rejection`, s.hr.cookie)).emailPreview
  const candidateSend = { application: candidate.id, kind: candidatePreview.kind, digest: candidatePreview.digest }
  const candidateDelivery = await api('hiring.email.send', s.hr.cookie, candidateSend)
  assert.equal(candidateDelivery.status, 'refused')
  const candidateTemplates = await api(templatePath, owner)
  const candidateTimeline = (await api(candidatePath, s.hr.cookie)).timeline
  const enrollment = await api('benefits.offer', s.hr.cookie, { period: s.employee.period, plan: 'Archive health plan', deadline: day(-1) })
  await api('benefits.respond', s.employee.cookie, { offer: enrollment.id, choice: 'elect' })
  await api('benefits.confirm', s.hr.cookie, { offer: enrollment.id, reference: 'ARCHIVE-CARRIER-REFERENCE', coverageStart: day(0) })
  const benefitsBefore = (await api('benefits', s.hr.cookie)).offers
  await signatureTemplateProof(server,owner,s)
  const signingState=await signingRestoreSource(server,owner,s)
  const signatureDefinitions=await api('signature-templates',owner)
  const texas = await f.api('location.create', { name: 'Austin', timezone: 'America/Chicago', workState: 'TX' })
  const texasEntity = await f.api('entity.create', { name: 'Restore Texas LLC' })
  const filedHire = await f.join('filed-texas-hire', { locationId: texas.id })
  const texasReport = `texas-new-hires/${filedHire.period}`
  await f.api('period.entity', { period: filedHire.period, entity: texasEntity.id })
  const { revision } = await api(texasReport, s.hr.cookie)
  await api('texasNewHire.receipt', s.hr.cookie, { period: filedHire.period, revision, receipt: 'SYNTHETIC-TX-RESTORE-RECEIPT' })
  const filedBefore = await api(texasReport, s.hr.cookie)
  const policyFollowup=await api('policy.escalate',s.employee.cookie,{})
  // Native level-bound credentials are environment authority, never portable data.
  const credentialReview = await api('level.preview', owner, { kind: 'level', name: 'synthetic-willow-restore-credential', permissions: [], scope: { kind: 'everyone' } })
  const credentialLevel = await api('level.apply', owner, { review: credentialReview.id })
  const credential = await api('apiKey.issue', owner, { name: 'synthetic-willow-restore-key', level: credentialLevel.id, expiresAt: new Date(Date.now() + 86400000).toISOString() })
  const oauthClient=await api('apiKey.issue',owner,{name:'synthetic-willow-restore-oauth',level:credentialLevel.id,expiresAt:new Date(Date.now()+86400000).toISOString(),credentialType:'oauth_client',redirectUri:'https://partner.example.test/callback'})
  const exchange=base=>fetch(base+'/api/willow/oauth/token',{method:'POST',headers:{authorization:'Basic '+Buffer.from(oauthClient.id+':'+oauthClient.token).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials'})
  const oauthResponse=await exchange(origin);assert.equal(oauthResponse.status,200)
  const oauthToken=(await oauthResponse.json()).access_token
  const verifier='synthetic-willow-restore-proof-'.repeat(3)
  const {createHash}=await import('node:crypto')
  const consent=await api('oauth.authorize',owner,{client:oauthClient.id,redirectUri:'https://partner.example.test/callback',codeChallenge:createHash('sha256').update(verifier).digest('base64url'),codeChallengeMethod:'S256',state:'synthetic-willow-restore-state',reason:'synthetic-willow-restore-consent'})
  const code=new URL(consent.redirectUri).searchParams.get('code')
  const partnerResponse=await fetch(origin+'/api/willow/oauth/token',{method:'POST',headers:{authorization:'Basic '+Buffer.from(oauthClient.id+':'+oauthClient.token).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:'https://partner.example.test/callback',code_verifier:verifier})})
  assert.equal(partnerResponse.status,200)
  const partner=await partnerResponse.json()

  assert.equal((await fetch(origin+'/api/willow/people',{headers:{authorization:'Bearer '+oauthToken}})).status,200)
  assert.ok(credential.token)
  const credentialRead = await fetch(origin + '/api/willow/people', { headers: { authorization: `Bearer ${credential.token}` } })
  assert.equal(credentialRead.status, 200, 'Source credential works and creates native rate-limit state')
  const webhookKey=await api('apiKey.issue',owner,{name:'synthetic-willow-16101',level:credentialLevel.id,writeScopes:['webhooks.manage'],expiresAt:new Date(Date.now()+86400000).toISOString()})
  const webhookResponse=await fetch(origin+'/api/willow/v1/webhooks',{method:'POST',headers:{authorization:'Bearer '+webhookKey.token,'content-type':'application/json'},body:JSON.stringify({endpoint:'https://synthetic-willow-16100.example.com/receive',fields:['name'],events:['employee.created']})})
  assert.equal(webhookResponse.status,200)
  const webhook=await webhookResponse.json()
  await api('webhook.approve',owner,{webhook:webhook.data.id,consent:true})
  const customSnapshots = await archiveCustomFields(api, owner, s.employee.person)
  await api('member.locale', s.employee.cookie, { locale: 'es-US' })
  const leaveDates = { startDate: day(3), endDate: day(4) }
  const holiday = { date: leaveDates.endDate, name: 'Company anniversary' }
  await api('leave.holiday.save', s.hr.cookie, holiday)
  const leave = await api('leave.request', s.employee.cookie, { account: s.employee.account, ...leaveDates, reason: 'RESTORE-CONFIDENTIAL' })
  assert.equal(leave.minutes, 480)
  await api('leave.decide', owner, { request: leave.id, decision: 'approve' })
  await api('access.end', owner, { person: s.ended.person })
  // EEO-001: answers, an HR-recorded category, the compliance grant and the contractor setting travel in the owner archive.
  await api('eeo.grant', owner, { member: s.hr.member, enabled: true })
  await api('eeo.self.write', s.employee.cookie, { hispanic: 'no', races: ['white', 'asian'], sex: 'female' })
  await api('eeo.self.write', s.payroll.cookie, { hispanic: 'declined', sex: 'declined' })
  await api('eeo.record', s.hr.cookie, { person: s.payroll.person, dimension: 'race_ethnicity', category: 'white', employmentRecord: 'synthetic-willow-restore', ruleVersion: 'eeo1-component1-2024' })
  await api('contractor.set', owner, { contractor: true, covered: true })
  const eeoBefore = [await api(`eeo/person/${s.employee.person}`, s.hr.cookie), await api(`eeo/person/${s.payroll.person}`, s.hr.cookie)]
  // DATA-001: restored authority must pause even when provider bindings are available.
  await api('connections.notices', owner, { enabled: true })
  await api('connections.model', owner, { model: 'restore-proof-model' })
  await api('okta.configure',owner,{enabled:true,consent:true,reason:'Explicit source consent before archive'})
  const aiConfig={enabled:true,policies:true,workflows:true,model:'gpt-4.1-mini',capUsd:'0.01',dataScope:'policy-and-leave-numbers',retention:'no-content',providerRetention:'standard',policyConsent:true,workflowConsent:true}
  await api('ai.configure',owner,aiConfig)
  const callsBeforeW4Draft = modelCalls
  const w4Workflow = await api('workflow.draft', owner, { template: w4.template, request: 'For everyone, assign task 2 to payroll due 0 days after start.' }, 409)
  assert.equal(w4Workflow.error, 'w4_workflow_requires_manual_review')
  assert.equal(modelCalls, callsBeforeW4Draft, 'A W-4 workflow is refused before requesting a model draft')
  const included=(await api('policies',owner))[0].versions.find(version=>version.status==='approved')
  await api('ai.policy.include',owner,{version:included.id,included:true})
  await api('policy.answer',s.employee.cookie,{question:`What is my PTO balance? ${questionCanary}`})
  const aiSource=await publishTemplate(server,owner,{kind:'mover',name:'Approval restore',taskTitle:['Review payroll handoff'],taskAssignee:['payroll'],taskDueDays:['0']})
  const workflow=await api('workflow.draft',owner,{template:aiSource.id,request:'For everyone, assign task 1 to payroll due 0 days after start.'})
  // The provider edge returns the controlled structure without extra fields.
  assert.equal(workflow.status,'pending')
  const workflowBefore=await api(`ai-workflows/${workflow.id}`,owner)
  await api('workflow.step.approve',s.payroll.cookie,{workflow:workflow.id,position:1,authority:'payroll',revision:workflowBefore.revision})
  assert.equal((await api(`ai-workflows/${workflow.id}`,owner)).approvals[0].approvals.length,1)
  await api('import.settings', owner, { enabled: true, revokedKids: ['restore-revoked-key'] })
  const sourceImportSettings = await api('import-settings', owner)
  assert.equal(sourceImportSettings.enabled, true, 'DATA-001: source Business imports enabled through owner action')
  assert.deepEqual(sourceImportSettings.revokedKids, ['restore-revoked-key'])
  const pending = await f.join('restorequeue', { startDate: day(10), locationId: texas.id })
  await f.api('period.entity', { period: pending.period, entity: texasEntity.id })
  const pendingTexasReport = `texas-new-hires/${pending.period}`
  const pendingBefore = await api(pendingTexasReport, s.hr.cookie)
  const pendingCase = await api(`cases/${pending.case}`, owner)
  await api('webhook.run',owner,{})
  const webhookLog=await fetch(origin+'/api/willow/v1/webhooks/'+webhook.data.id+'/deliveries',{headers:{authorization:'Bearer '+webhookKey.token}})
  assert.ok((await webhookLog.json()).deliveries.length>0,'Archive source holds an active hook and delivery custody')
  const payroll = await api('payroll.draft', owner, { periodStart: day(-120), periodEnd: day(20) })
  const noticeHistory = (await api('connections', owner)).history
  assert.ok(sourceNotices > 0)
  const members = await api('members', owner)
  const token = await server.outstanding('employee@example.com')
  assert.equal((await request(origin, `/auth/confirm?token=${encodeURIComponent(token)}`)).status, 200, 'source token is outstanding and valid')
  const before = await api(`people/${s.employee.person}`, owner)
  const opening = await api('hiring.opening', owner, { name: 'Recovery support', stages: ['New', 'Interview'], members: [s.managera.member] })
  const posting = { opening: opening.id, location: 'Oakland, CA', description: 'Help customers recover their records.', payMin: 31, payMax: 37, payPeriod: 'hour' }
  const approved = await api('hiring.posting.approve', owner, { ...posting, revision: opening.revision })
  const published = await api('hiring.posting.publish', owner, { opening: opening.id, revision: approved.revision })
  const careersPath = `/careers/${opening.id}`
  const applicationForm = new URLSearchParams({ name: 'Recovery applicant', contactEmail: 'careers-recovery@example.test', submission: randomUUID() })
  assert.equal((await server.raw(careersPath, { form: applicationForm })).status, 303)
  const hiringPath = `hiring/openings/${opening.id}`
  const openingBefore = await api(hiringPath, owner)
  assert.equal(openingBefore.candidates.length, 1)
  const applicationId = openingBefore.candidates[0].id
  const applicationPath = `hiring/applications/${applicationId}`
  const applicationBefore = await api(applicationPath, owner)
  await server.close(); server = null
  await command(source, ['export', '--output', 'exports/access.rer'])
  const data = await readFile(join(source, 'exports/access.rer')), records = []
  for(const canary of [questionCanary,providerCanary])assert.ok(!data.includes(Buffer.from(canary)),'Raw question and provider response content never enters an archive')
  for await (const record of readArchive(new ReadableStream({ start(c) { c.enqueue(data); c.close() } }))) records.push(record)
  const header = records[0]
  assert.ok(!data.includes(Buffer.from(webhook.secret)),'Webhook signing authority never enters archive bytes')
  assert.ok(!data.includes(Buffer.from(credential.token)), 'Archive bytes never contain the generated bearer token')
  for(const secret of [oauthClient.token,oauthToken,code,partner.access_token,partner.refresh_token])assert.ok(!data.includes(Buffer.from(secret)),'OAuth authority never enters archive bytes')
  for (const table of ['wl_api_credentials', 'wl_api_credential_limits','wl_oauth_tokens','wl_oauth_codes','wl_oauth_refresh','wl_webhooks','wl_webhook_deliveries']) assert.ok(!header.tables.some(item => item.name === table), `${table} is excluded from the archive inventory`)
  for(const table of ['wl_sign_templates','wl_sign_template_approvals']) assert.ok(header.tables.some(t=>t.name===table),'Native signature definitions and approval history enter the owner archive')
  assert.ok(!header.tables.some(t => /^oa_/.test(t.name)), 'auth credentials, sessions and tokens excluded')
  const items = records.filter(r => r.kind === 'part').flatMap(r => r.items)
  assert.deepEqual(items.filter(item => item.table === 'wl_company_holidays').map(item => item.row), [holiday])
  assert.ok(!data.includes(Buffer.from(preboardingLink)), 'archive bytes exclude the invitation link')
  const archivedPacket = items.find(item => item.table === 'wl_preboard_packets' && item.row.id === packet.id).row
  assert.ok(!Object.hasOwn(archivedPacket, 'portal_hash'), 'archive rows exclude preboarding bearer authority')
  assert.ok(!/^[a-f0-9]{64}$/.test(archivedPacket.token_hash), 'archive rows replace the historical bearer digest')
  const exportedSheet = timesheetRow(items, approvedSheet)
  assert.equal(exportedSheet.person_id, hourly.person)
  assert.equal(exportedSheet.approved_by, s.managera.member)
  const archivedApplication = items.find(item => item.table === 'wl_hiring_applications' && item.row.id === applicationId)?.row
  assert.equal(archivedApplication?.careers_request_hash, createHash('sha256').update(applicationForm.get('submission')).digest('hex'))
  assert.ok(!data.includes(Buffer.from(applicationForm.get('submission'))), 'Only the hash of the form submission ID is archived')
  const hiringTables = ['wl_hiring_email_templates', 'wl_hiring_email_deliveries']
  const hiringRows = archived => archived.filter(item => hiringTables.includes(item.table))
    .map(({ table, row }) => ({ table, row }))
    .toSorted((a, b) => a.table.localeCompare(b.table) || a.row.kind.localeCompare(b.row.kind))
  assert.deepEqual(hiringRows(items).filter(item => item.table === hiringTables[0]).map(item => item.row), candidateTemplates)
  const archivedDelivery = hiringRows(items).find(item => item.table === hiringTables[1]).row
  assert.equal(archivedDelivery.id, candidateDelivery.id)
  assert.equal(archivedDelivery.provider, 'sendgrid')
  const texasReceiptRows = items.filter(item => item.table === 'wl_texas_new_hire_receipts')
  assert.equal(texasReceiptRows.length, 1)
  assert.equal(texasReceiptRows[0].row.receipt, filedBefore.receipt.reference)
  const benefitRows = items.filter(item => item.table === 'wl_benefit_offers')
  assert.equal(benefitRows.length, 1, 'The complete benefits record enters the owner archive')
  assert.ok(!items.some(item => ['wl_api_credentials', 'wl_api_credential_limits','wl_oauth_tokens','wl_oauth_codes','wl_oauth_refresh','wl_webhooks','wl_webhook_deliveries'].includes(item.table)), 'Credential custody and limits have no archived rows')
  for (const table of ['wl_eeo_answers', 'wl_eeo_recorded', 'wl_contractor_status']) assert.ok(items.some(item => item.table === table), `EEO-001: ${table} is in the owner archive`)
  // ROLE-001: portable authority is the exact union of direct and assigned grants.
  for (const member of members.filter(member => !member.owner)) {
    const assigned = items.filter(item => item.table === 'wl_member_levels' && item.row.member_id === member.id).map(item => item.row.level_id)
    const grants = items.filter(item => item.table === 'wl_permissions' && item.row.member_id === member.id || item.table === 'wl_level_permissions' && assigned.includes(item.row.level_id)).map(item => item.row.permission)
    assert.deepEqual([...new Set(grants)].sort(), [...member.permissions].sort(), 'ROLE-001 archive preserves the exact authority sources, including empty combinations')
  }
  const settings = items.find(item => item.table === 'wl_connections').row
  assert.equal(items.find(item => item.table === 'wl_members' && item.row.id === s.employee.member).row.locale, 'es-US', 'DATA-001: the owner archive carries the saved language')
  assert.equal(settings.notices, 0, 'DATA-001: export pauses notice authority')
  assert.equal(settings.oidc, 0, 'DATA-001: export pauses identity authority')
  assert.equal(settings.model, null, 'DATA-001: export pauses model authority')
  const importSettings = items.filter(item => item.table === 'ik_door_settings')
  assert.equal(importSettings.length, 1, 'DATA-001: owner enabled Business imports through the public setting')
  assert.equal(importSettings[0].row.enabled, 0, 'DATA-001: export pauses Business import authority')
  assert.ok(items.some(item => item.table === 'ik_door_revoked_keys' && item.row.kid === 'restore-revoked-key'), 'DATA-001: permanent key revocation is portable')
  server = await harness({persistTo:join(source,'.wrangler/state'),port:sourcePort,bindings:modelBindings,provider:provider('source')})
  const sourceOwner = await server.signIn('owner@example.com')
  assert.equal((await server.raw(preboardingLink)).status, 200, 'export leaves the original invitation working')
  const sourceConnections = await api('connections', sourceOwner)
  assert.equal((await api('ai-controls',sourceOwner)).settings.enabled,1,'Export leaves source assistant consent enabled')
  assert.equal((await api(`ai-workflows/${workflow.id}`,sourceOwner)).approvals[0].approvals.length,1,'Export leaves source signoffs unchanged')
  assert.equal(sourceConnections.notices, true)
  assert.equal(sourceConnections.provisioning.enabled,true,'Export preserves source Okta consent')
  assert.equal(sourceConnections.model.selected, 'restore-proof-model', 'export leaves source authority unchanged')
  assert.deepEqual(await api('import-settings', sourceOwner), sourceImportSettings, 'DATA-001: export leaves source Business authority and revoked keys unchanged')
  for (const snapshot of customSnapshots) assert.deepEqual((await api(`people/${s.employee.person}?asOf=${snapshot.asOf}`, sourceOwner)).customFields, snapshot, 'DATA-001: export leaves source custom metadata, corrections and retirement unchanged')
  await server.close(); server = null
  await clone(target)
  await mkdir(join(target, 'exports'), { recursive: true }); await copyFile(join(source, 'exports/access.rer'), join(target, 'exports/access.rer'))
  const oldArchive = await enabledArchive(records)
  await writeFile(join(target, 'exports/enabled.rer'), oldArchive, { mode: 0o600 })
  const legacyRecords = []
  for await (const record of readArchive(new ReadableStream({ start(c) { c.enqueue(oldArchive); c.close() } }))) legacyRecords.push(record)
  const legacySettings = legacyRecords.filter(r => r.kind === 'part').flatMap(r => r.items).find(item => item.table === 'wl_connections').row
  assert.equal(legacySettings.notices, 1)
  assert.equal(legacySettings.oidc, 1)
  assert.equal(legacySettings.model, 'restore-proof-model', 'DATA-001: authentic legacy fixture carries live authority')
  const legacyImportSettings = legacyRecords.filter(r => r.kind === 'part').flatMap(r => r.items).filter(item => item.table === 'ik_door_settings')
  assert.equal(legacyImportSettings.length, 1)
  assert.equal(legacyImportSettings[0].row.enabled, 1, 'DATA-001: legacy archive carries live Business import authority')
  const imported = await command(target, ['import', '--input', 'exports/enabled.rer', '--yes', '--json'])
  const events = imported.split('\n').flatMap(line => { try { return [JSON.parse(line)] } catch { return [] } })
  const report = events.find(event => event.event === 'result' && event.ok)
  assert.ok(report, 'DATA-001: public import returns a successful receipt')
  assert.deepEqual(report.safetyChanges?.toSorted((a, b) => a.table.localeCompare(b.table) || a.column.localeCompare(b.column)), [
    { table: 'ik_door_settings', column: 'enabled', value: 0, rows: 1 },
    { table: 'wl_ai_settings', column: 'consent_version', value: '', rows: 1 },
    { table: 'wl_ai_settings', column: 'enabled', value: 0, rows: 1 },
    { table: 'wl_ai_settings', column: 'policies', value: 0, rows: 1 },
    { table: 'wl_ai_settings', column: 'provider_retention', value: 'unapproved', rows: 1 },
    { table: 'wl_ai_settings', column: 'workflows', value: 0, rows: 1 },
    { table: 'wl_connections', column: 'model', value: null, rows: 1 },
    { table: 'wl_connections', column: 'notices', value: 0, rows: 1 },
    { table: 'wl_connections', column: 'oidc', value: 0, rows: 1 },
  ], 'DATA-001: Base reports actual staged changes, with only safe values and aggregate counts')
  assert.equal(report.archiveHash, legacyRecords.at(-1).archiveHash, 'DATA-001: receipt authenticates original archive bytes')
  assert.equal(report.contentHash, legacyRecords.at(-1).contentHash, 'DATA-001: original content integrity is preserved')
  assert.deepEqual(await readFile(join(target, 'exports/enabled.rer')), oldArchive, 'DATA-001: original backup bytes untouched')
  await command(target, ['export', '--output', 'exports/round-trip.rer'])
  const roundTripRows = [], roundTripBytes = await readFile(join(target, 'exports/round-trip.rer'))
  const w4Row = item => ['wl_w4_versions', 'wl_w4_receipts'].includes(item.table)
  for await (const record of readArchive(new ReadableStream({ start(c) { c.enqueue(roundTripBytes); c.close() } }))) {
    if (record.kind === 'part') roundTripRows.push(...record.items.filter(w4Row))
  }
  assert.equal(items.filter(w4Row).length, 4)
  assert.deepEqual(roundTripRows.map(item => item.row), items.filter(w4Row).map(item => item.row), 'Every W-4 version and receipt field round-trips')
  const targetPort = await setup(target)
  await command(target, ['export', '--output', 'exports/roundtrip.rer'])
  const roundtrip = await readFile(join(target, 'exports/roundtrip.rer')), restoredBenefitRows = []
  for await (const record of readArchive(new Blob([roundtrip]).stream())) {
    if (record.kind === 'part') restoredBenefitRows.push(...record.items.filter(item => item.table === 'wl_benefit_offers'))
  }
  assert.deepEqual(restoredBenefitRows, benefitRows, 'Every exported enrollment column survives import and re-export')
  destination = await harness({persistTo:join(target,'.wrangler/state'),port:targetPort,bindings:modelBindings,provider:provider('restored')})
  restored=destination.origin
  // First restored-member request uses the actual HTML form, before any JSON
  // magic-link request could recreate identities as a side effect.
  const formPage=await destination.raw('/signin')
  assert.match(await formPage.text(),/action="\/auth\/magic-link"/)
  await destination.raw('/auth/magic-link',{form:new URLSearchParams({email:'employee@example.com',returnTo:'/app'})})
  const htmlEmployee = await destination.signIn('employee@example.com',{requested:true})
  const newOwner = await destination.signIn('owner@example.com')
  const restoredHome = await destination.raw('/app', { cookie: newOwner })
  assert.equal(restoredHome.status, 303, 'WIL-17: a source installer audit cannot complete owner setup on the destination')
  assert.equal(restoredHome.headers.get('location'), '/setup')
  await confirm(restored, newOwner)
  const after = apiAt(restored)
  assert.deepEqual((await after('company', htmlEmployee)).announcements.find(row => row.id === initialAnnouncement.id), initialAnnouncement, 'WIL-17: the company announcement and its revision survive restore')
  const leaveQuery = new URLSearchParams(leaveDates)
  await after(`leave-calendar?${leaveQuery}`, s.employee.cookie, undefined, 401)
  assert.deepEqual((await after(`leave-calendar?${leaveQuery}`, htmlEmployee)).holidays, [holiday])
  const restoredQuote = await after(`quote?account=${s.employee.account}&${leaveQuery}`, htmlEmployee)
  assert.equal(restoredQuote.minutes, 480)
  assert.deepEqual(restoredQuote.days.map(({ date, minutes, holiday }) => [date, minutes, holiday]), [
    [leaveDates.startDate, 480, undefined], [leaveDates.endDate, 0, holiday.name],
  ])
  assert.equal((await destination.raw(preboardingLink)).status, 404, 'the source invitation cannot open contact details in its restore')
  assert.equal((await destination.raw(preboardingLink, { body: { step: 'contacts', phone: '206-555-0161' } })).status, 404, 'the source invitation cannot modify restored contact details')
  assert.deepEqual(await after(`preboarding/${packet.id}`, newOwner), contactBefore, 'the submitted details, revision and correction survive restore')
  assert.deepEqual(await after('preboarding/packet-types', newOwner), packetTypesBefore, 'role and work state requirements survive restore')
  const restoredPacket = (await after('preboarding', newOwner)).find(row => row.id === packet.id)
  assert.equal(restoredPacket.linkAvailable, false, 'HR sees that the restored link needs replacement')
  const sheetPath = `time/sheets/${approvedSheet.id}`
  await after(sheetPath, sourceHourly, undefined, 401)
  const restoredHourly = await destination.signIn('archive-hourly@example.com')
  assert.deepEqual(await after(sheetPath, restoredHourly), approvedSheet, 'Approved punches, breaks and total survive the CLI restore')
  assert.deepEqual(await after(hiringPath, newOwner), openingBefore, 'Archive preserves every public posting field and pipeline entry')
  assert.deepEqual(await after(applicationPath, newOwner), applicationBefore, 'Archive preserves applicant attribution and timeline')
  const restoredPosting = await destination.raw(careersPath)
  assert.equal(restoredPosting.status, 200)
  assert.match(await restoredPosting.text(), /\$31–\$37 USD per hour/)
  assert.equal((await destination.raw(careersPath, { form: applicationForm })).status, 303)
  assert.equal((await after(hiringPath, newOwner)).candidates.length, 1, 'Retry still creates no duplicate after restore')
  await after('hiring.posting.close', newOwner, { opening: opening.id, revision: published.revision })
  assert.equal((await destination.raw(careersPath)).status, 404)
  const w4Employee = await destination.signIn('taylor.w4@example.com')
  assert.deepEqual(await after(`tax-forms/${w4.case}`, w4Employee), w4Before)
  for (const [index, row] of w4Before.versions.entries()) {
    assert.deepEqual(await download(destination, row.pdf, w4Employee), w4Pdfs[index])
    assert.equal((await destination.raw(row.pdf, { cookie: w4.employee })).status, 303)
  }
  await signingRestoreProof(destination,newOwner,htmlEmployee,signingState)
  assert.deepEqual(await after('signature-templates',newOwner),signatureDefinitions,'Native template versions, exact digests, placements and historical approvals survive the actual CLI restore')
  await after('signature-templates',owner,undefined,401)
  assert.equal((await fetch(restored + '/api/willow/people', { headers: { authorization: `Bearer ${credential.token}` } })).status, 401, 'A source bearer credential cannot authenticate after restore')
  assert.equal((await exchange(restored)).status,401,'Source OAuth client cannot exchange after restore')
  assert.equal((await fetch(restored+'/api/willow/people',{headers:{authorization:'Bearer '+partner.access_token}})).status,401,'Source partner access token cannot read after restore')
  assert.equal((await fetch(restored+'/api/willow/oauth/token',{method:'POST',headers:{authorization:'Basic '+Buffer.from(oauthClient.id+':'+oauthClient.token).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:partner.refresh_token})})).status,401,'Source partner refresh cannot exchange after restore')

  assert.equal((await fetch(restored+'/api/willow/people',{headers:{authorization:'Bearer '+oauthToken}})).status,401,'Source OAuth token cannot read after restore')
  assert.deepEqual(await after('api-credentials', newOwner), [], 'Restored owner credential metadata starts empty')
  await after('me', s.employee.cookie, undefined, 401)
  await after('member.locale', s.employee.cookie, { locale: 'en-US' }, 401)
  assert.equal((await after('me', htmlEmployee)).locale, 'es-US', 'DATA-001: the restored employee keeps their display language')
  assert.equal((await after('me', newOwner)).locale, 'en-US', 'DATA-001: other restored members keep their own display language')
  assert.notEqual((await request(restored, '/auth/confirm', undefined, { token })).status, 303, 'source token cannot confirm at destination')
  const restoredMembers = await after('members', newOwner)
  for (const member of members) {
    const found = restoredMembers.find(m => m.id === member.id)
    assert.ok(found); assert.equal(found.person, member.person); assert.deepEqual(found.permissions, member.permissions); assert.equal(found.status, member.status)
  }
  const cookies = {}, failures = []
  for (const who of ['employee', 'payroll', 'hr', 'invited']) {
    try { cookies[who] = who === 'employee' ? htmlEmployee : await destination.signIn(`${who}@example.com`); const me = await after('me', cookies[who]); assert.equal(me.id, s[who].member); console.log(`restored ${who}: email sign-in PASS`) }
    catch (error) { failures.push(who); console.log(`restored ${who}: email sign-in FAIL (${error.message.split('\n')[0]})`) }
  }
  await assert.rejects(destination.signIn('ended@example.com'), /no sign-in message/)
  console.log('restored ended: denied; source cookie/token: denied; IDs/grants: preserved')
  assert.deepEqual(failures, [], 'every active restored member can sign in')
  assert.deepEqual(await after(templatePath, cookies.hr), candidateTemplates)
  assert.deepEqual((await after(candidatePath, cookies.hr)).timeline, candidateTimeline)
  await after(candidatePath, cookies.employee, undefined, 404)
  const restoredDelivery = await after('hiring.email.send', cookies.hr, candidateSend)
  assert.deepEqual([restoredDelivery.id, restoredDelivery.status, restoredDelivery.failure], [candidateDelivery.id, candidateDelivery.status, candidateDelivery.failure])
  assert.equal(candidateMailCalls, 1, 'Restore preserves the attempt and never submits the old message again')
  assert.deepEqual((await after('benefits', cookies.hr)).offers, benefitsBefore, 'The restored HR member reads the same benefits record')
  assert.equal((await after('benefits', cookies.employee)).offers[0].confirmation.reference, undefined)
  assert.deepEqual((await after('benefits', cookies.payroll)).offers, [])
  for (const [who, expected] of [['employee', 'member'], ['payroll', 'member'], ['hr', 'admin'], ['invited', 'member']]) {
    const session = await (await request(restored, '/auth/session', cookies[who])).json()
    assert.equal(session.operator.role, expected)
  }
  const allMembers = await after('members', newOwner)
  assert.equal(allMembers.find(m => m.id === s.hr.member).signIn, 'active')
  const self = await after(`people/${s.employee.person}`, cookies.employee)
  assert.deepEqual(self.customFields, customSnapshots.at(-1), 'DATA-001: ordinary restored employee reads the complete custom schema and value history')
  for (const snapshot of customSnapshots) {
    const path = `people/${s.employee.person}?asOf=${snapshot.asOf}`
    assert.deepEqual((await after(path, newOwner)).customFields, snapshot, 'DATA-001: archive restores custom metadata and dated values through the owner profile')
    assert.deepEqual((await after(path, cookies.employee)).customFields, snapshot, 'DATA-001: restored employee retains original definitions, corrections, clears and retirement')
  }
  assert.deepEqual([await after(`eeo/person/${s.employee.person}`, cookies.hr), await after(`eeo/person/${s.payroll.person}`, cookies.hr)], eeoBefore, 'EEO-001: restored answers, sources, HR-recorded categories and the compliance grant read exactly as before')
  assert.equal((await after('eeo/self', cookies.employee)).form.contractor, true, 'EEO-001: the contractor setting is restored')
  await after(`eeo/person/${s.employee.person}`, newOwner, undefined, 403)
  for (const who of ['hr', 'payroll', 'employee']) assert.ok(!/asian|white|hispanic|declined|female/i.test(await (await request(restored, '/app/exports/employees.csv?scope=organization&fields=name,workEmail,jobTitle', cookies[who])).text()), 'EEO-001: no employee export carries an EEO value')
  assert.deepEqual(self.private, before.private)
  assert.deepEqual(self.employment, before.employment.map(({ payrollId, ...period }) => ({...period,terms:period.terms.map(({pay,...terms})=>terms)})))
  assert.equal(self.pay,undefined,'A restored self profile still needs its explicit compensation right')
  assert.deepEqual(self.leave.accounts[0].ledger, before.leave.accounts[0].ledger)
  assert.ok(!('private' in await after(`people/${s.employee.person}`, cookies.payroll)))
  assert.ok((await after(`people/${s.employee.person}`, cookies.payroll)).pay)
  assert.ok(!(await after(`people/${s.employee.person}`, cookies.hr)).pay)
  const employeeDoc = self.documents[0].versions[0].id
  const file = `/app/files/document/${employeeDoc}`
  assert.equal(await (await request(restored, file, cookies.employee)).text(), 'RESTORED-CONTRACT')
  assert.equal((await request(restored, file, cookies.payroll)).status, 404)
  const restoredLeave = await after(`leave/${leave.id}`, cookies.hr)
  assert.equal(restoredLeave.reason, 'RESTORE-CONFIDENTIAL')
  assert.deepEqual(restoredLeave.calculation.days, restoredQuote.days)
  await after(`leave/${leave.id}`, cookies.payroll, undefined, 404)
  const paused = await after('connections', newOwner)
  assert.equal(paused.provisioning.enabled,false,'Restored runtime credentials never restore Okta consent')
  await after('okta.preview',newOwner,{task:'synthetic-willow-16805'},409)
  const restoredImportSettings = await after('import-settings', newOwner)
  assert.equal(restoredImportSettings.enabled, false, 'DATA-001: Business import authority stays paused after native sign-in')
  assert.deepEqual(restoredImportSettings.revokedKids, sourceImportSettings.revokedKids, 'DATA-001: restore preserves permanent key revocations')
  assert.equal(paused.notices, false)
  assert.equal(paused.identity.enabled, false)
  assert.equal(paused.model.configured, true)
  assert.equal(paused.model.selected, null)
  assert.equal((await after('model.draft', newOwner, { template: f.templates.joiner }, 409)).error, 'model_not_configured')
  assert.equal((await after('policy-escalations',cookies.employee)).find(row=>row.id===policyFollowup.id).status,'open','A native HR contact request survives restore without model activation')
  await after('policy.escalation.resolve',cookies.hr,{escalation:policyFollowup.id})
  const restoredAi=(await after('ai-controls',newOwner)).settings
  assert.equal(restoredAi.enabled,0);assert.equal(restoredAi.policies,0);assert.equal(restoredAi.workflows,0);assert.equal(restoredAi.provider_retention,'unapproved')
  await after('policy.answer',cookies.employee,{question:'What is my PTO balance?'},409)
  await after('workflow.draft',newOwner,{template:aiSource.id,request:'For everyone, assign task 1 to payroll due 0 days after start.'},409)
  const restoredWorkflow=await after(`ai-workflows/${workflow.id}`,newOwner)
  assert.equal(restoredWorkflow.approvals[0].approvals.length,0,'Portable history cannot authorize privileged publication')
  await after('workflow.preview',newOwner,{workflow:workflow.id},409)
  assert.equal(modelCalls,2,'Restored calls are refused before the provider edge')
  assert.deepEqual((await after(`cases/${pending.case}`, newOwner)).tasks, pendingCase.tasks)
  assert.deepEqual(await after(texasReport, cookies.hr), filedBefore)
  assert.deepEqual(await after(pendingTexasReport, cookies.hr), pendingBefore)
  assert.ok((await after('work', cookies.hr)).items.some(item => item.source === `texas-new-hire:${pending.period}`))
  await after(texasReport, await destination.signIn('managera@example.com'), undefined, 404)
  assert.equal((await after(`payroll/${payroll.id}`, newOwner)).status, 'draft')
  for (const notice of noticeHistory) assert.deepEqual(paused.history.find(row => row.id === notice.id), notice)
  if (process.env.WILLOW_RESTORE_BROWSER === '1') {
    const { chromium } = await import(process.env.WILLOW_PLAYWRIGHT_PATH ? pathToFileURL(process.env.WILLOW_PLAYWRIGHT_PATH).href : '@playwright/test')
    browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
    const context = await browser.newContext({ ignoreHTTPSErrors: true })
    await context.addCookies(newOwner.split('; ').map(value => ({ name: value.slice(0, value.indexOf('=')), value: value.slice(value.indexOf('=') + 1), url: restored })))
    const page = await context.newPage()
    assert.ok(process.env.WILLOW_EVIDENCE_DIR)
    await mkdir(process.env.WILLOW_EVIDENCE_DIR, { recursive: true })
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 }); await page.goto(restored + '/app/connections')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await page.screenshot({ path: `${process.env.WILLOW_EVIDENCE_DIR}/DATA-001-restored-connections-${width}.png`, fullPage: true })
    }
    await context.close(); await browser.close(); browser = null
  }
  // HR's restored admin auth role can invite and end access through real auth.
  const newcomer = await after('joiner.start', cookies.hr, { template: f.templates.joiner, legalName: 'After restore', workEmail: 'new@example.com', startDate: day(0), employmentType: 'full_time', jobTitle: 'Staff', scheduleId: f.schedule })
  await after('access.give', cookies.hr, { person: newcomer.person })
  await after('access.end', cookies.hr, { person: newcomer.person })
  await after('work.run',newOwner,{})
  assert.ok(!(await after('signature-requests',newOwner)).some(r=>r.cohort===signingState.cohort&&r.person===newcomer.person),'Restore cannot resume the prior future-joiner policy')
  assert.equal(restoredNotices, 0, 'business work stays quiet until owner reauthorization')
  assert.equal((await after('connections', newOwner)).history.length, noticeHistory.length)
  await after('connections.notices', newOwner, { enabled: true })
  await after('connections.model', newOwner, { model: 'restore-proof-model' })
  await after('import.settings', newOwner, { enabled: true })
  assert.deepEqual(await after('import-settings', newOwner), sourceImportSettings, 'DATA-001: owner reauthorizes Business imports without unrevoking a key')
  await after('joiner.start', newOwner, { template: f.templates.joiner, legalName: 'Authorized after restore', workEmail: 'authorized@example.com', startDate: day(1), employmentType: 'full_time', jobTitle: 'Staff', scheduleId: f.schedule })
  assert.ok(restoredNotices > 0)
  const resumed = await after('connections', newOwner)
  assert.equal(resumed.model.selected, 'restore-proof-model')
  for (const notice of noticeHistory) assert.deepEqual(resumed.history.find(row => row.id === notice.id), notice, 'old deliveries never replay')
  await destination.close(); destination = null
  await command(target, ['export', '--output', 'exports/restored.rer'])
  const restoredArchive = await readFile(join(target, 'exports/restored.rer')), restoredItems = []
  for await (const record of readArchive(new ReadableStream({ start(c) { c.enqueue(restoredArchive); c.close() } }))) {
    if (record.kind === 'part') restoredItems.push(...record.items)
  }
  assert.deepEqual(hiringRows(restoredItems), hiringRows(items), 'Candidate correspondence round-trips every archived field')
  assert.deepEqual(timesheetRow(restoredItems, approvedSheet), exportedSheet, 'Re-export preserves every stored timesheet field')
  assert.deepEqual(restoredItems.filter(item => item.table === 'wl_texas_new_hire_receipts'), texasReceiptRows, 'The owner archive round-trip preserves every Texas receipt field')
  server = await harness({persistTo:join(source,'.wrangler/state'),port:sourcePort,bindings:modelBindings,provider:provider('source')})
  const unchangedOwner = await server.signIn('owner@example.com')
  assert.equal((await server.raw(careersPath)).status, 200, 'Closing on the restored installation leaves the source posting live')
  assert.deepEqual(await api(hiringPath, unchangedOwner), openingBefore)
  assert.equal((await api('policy-escalations',unchangedOwner)).find(row=>row.id===policyFollowup.id).status,'open','Restored HR contact completion leaves the source request unchanged')
  console.log('DATA-001 restore pause: PASS; source unchanged, old enabled archive normalized and reported, typed custom metadata/value history and retirement preserved, preserved work/history, no replay, owner reauthorization')
  console.log('restore-access: PASS; ordinary identities, roles, private/pay/document/leave boundaries and HR invitation work')
} finally {
  if (browser) await browser.close()
  if (destination) await destination.close()
  if (server) await server.close()
  await rm(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
}
