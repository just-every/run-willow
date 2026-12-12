import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { publishTemplate } from './publish-template.mjs'
import { openComplianceFixtures } from './open-compliance-fixtures.mjs'

async function openSignatureFixtures(api, owner, person, folder) {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const source = await api('company.file', { folder, title: 'Service agreement', file: { filename: 'agreement.pdf', base64: Buffer.from(await pdf.save()).toString('base64') } })
  const category = await api('category.create', { name: 'Signed service agreements', subjectReads: true })
  const template = await api('signature.template', { source: source.versionId, title: 'Service agreement', category: category.id, signers: ['employee'],
    fields: [{ signer: 0, kind: 'signature', page: 1, x: 0.1, y: 0.5, width: 0.5, height: 0.1 }] })
  const { digest } = (await api('signature-templates')).find(item => item.id === template.id)
  await api('signature.template.approve', { template: template.id, digest, reviewed: true })
  const prepare = async () => {
    const review = await api('signature.preview', { template: template.id, people: [person], hr: owner.id, expiryDays: 7 })
    const sent = await api('signature.send', { review: review.id, digest: review.digest, approved: true })
    const request = await api(`signature-requests/${sent.requests[0]}`)
    const binding = { request: request.id, revision: request.revision, digest: request.digest }
    const payload = await api('signature.prepare', { ...binding, name: 'Juniper agreement signer' })
    return { review, binding, payload }
  }
  const signed = await prepare()
  await api('signature.act', { ...signed.binding, action: 'sign', consent: true, payload: signed.payload.id })
  const pending = await prepare()
  return {
    signaturePayloadFile: `/app/signature-payloads/${pending.payload.id}.pdf`,
    signatureReviewFile: `/app/signature-reviews/${pending.review.id}?person=${person}`,
    signatureFile: `/app/signatures/${signed.binding.request}.pdf`,
    signatureRequest: `/app/signatures/${signed.binding.request}`,
  }
}

async function openTaxFixtures(h, { api, employee, today, day, taxTemplate }) {
  const sign = async (memberApi, hire, firstName, lastName) => {
    const { formYear } = await memberApi(`tax-forms/${hire.case}`)
    return memberApi('w4.sign', {
      case: hire.case, formYear: String(formYear), firstName, lastName,
      address: '42 Invented Avenue', cityStateZip: 'Example City, TX 75000',
      ssn: '900-12-3456', filingStatus: 'single', declare: 'yes', signature: `${firstName} ${lastName}`,
    })
  }
  const current = await sign(api, employee, 'Juniper', 'Sample')
  const email = 'retained-w4@example.com'
  const former = await api('joiner.start', {
    template: taxTemplate, legalName: 'Reed Sample', workEmail: email,
    startDate: day(-30), employmentType: 'full_time', jobTitle: 'Service assistant',
  })
  await api('access.give', { person: former.person })
  const signed = await h.withMember(email, async memberApi => sign(memberApi, former, 'Reed', 'Sample'))
  await api('w4.receive', { version: signed.id, effectiveOn: today })
  await api('case.complete', { case: former.case })
  const leaver = await publishTemplate(h, undefined, {
    name: 'Service departure', kind: 'leaver', taskTitle: ['Review handover'], taskAssignee: ['hr'], taskDueDays: ['0'],
  })
  const departure = await api('leaver.start', { period: former.period, template: leaver.id, endDate: day(-1), reason: 'Synthetic assignment ended' })
  const { tasks } = await api(`cases/${departure.id}`)
  await api('task.complete', { task: tasks[0].id })
  await api('case.complete', { case: departure.id })
  await api('erasure.request', { person: former.person, source: 'own_request', receivedOn: today })
  const preview = await api(`erasure/preview?person=${former.person}`)
  assert.ok(preview.confirmable, 'The ended tax fixture is eligible for reviewed erasure')
  await api('erasure.confirm', { person: former.person, digest: preview.digest })
  const retained = (await api('retained')).records.find(row => row.store === 'w4_versions' && row.values.id === signed.id)
  assert.ok(retained?.pdf, 'The signed former employee PDF is in retained tax custody')
  return { w4Detail: `/app/tax-forms/${employee.case}`, w4File: current.pdf, retainedW4File: retained.pdf }
}

// Real records for the shipped detail pages, created through public actions.
export async function openAreaFixtures(h, { owner, employees, today, day, taxTemplate }) {
  const api = (path, data) => h.api(path, undefined, data)
  const employee = employees[0], colleague = employees[46]
  const member = (await api('members')).find(member => member.id === owner.id)
  assert.ok(member?.email, 'Local owner has a readable member email')
  const person = await api(`people/${employee.person}`)
  await api('person.update', {
    person: employee.person, revision: person.revision, legalName: person.legalName,
    preferredName: person.preferredName, employeeNumber: person.employeeNumber, workEmail: member.email,
  })
  const access = await api('access.give', { person: employee.person })
  assert.equal(access.id, owner.id, 'Public access action links the existing local owner')

  const { id: sheet } = await api('time.punch', { kind: 'clock-in' })
  const { revision } = await api(`time/sheets/${sheet}`)
  await api('time.punch', { kind: 'clock-out', sheet, revision })

  const entity = await api('entity.create', { name: 'Juniper Field Services Texas LLC' })
  await api('period.entity', { period: employee.period, entity: entity.id })
  const texas = await api(`texas-new-hires/${employee.period}`)
  assert.ok(texas.status === 'pending' && texas.legalEntity?.id === entity.id && texas.receipt === null, 'The Texas joiner has a pending filing report')

  const performance = await api('performance.cycle', {
    name: 'Annual development review', dueDate: day(20), people: [employee.person, colleague.person],
    questions: { self: ['Which delivery demonstrates your progress?'], peer: ['Which collaboration helped the team?'], manager: ['Which agreed outcome was delivered?'] },
  })
  const assignment = await api('performance.assign', { cycle: performance.id, person: employee.person, member: owner.id, role: 'self', dueDate: day(20) })
  await api('performance.respond', { assignment: assignment.id, answers: ['Completed the service handover and documented the team induction checklist.'] })
  const survey = await api('survey.create', {
    name: 'Onboarding check-in', kind: 'onboarding', mode: 'named', members: [owner.id], deliveryDate: today, dueDate: day(7),
    questions: [{ key: 'welcome', label: 'What helped you settle into the team?', type: 'text' }],
  })
  await api('survey.respond', { survey: survey.id, answers: { welcome: 'A clear induction checklist and time with the service team.' } })
  const plan = await api('survey.plan', { survey: survey.id, theme: 'Consistent team onboarding', plan: 'Publish the service induction checklist for all new starters.', ownerMember: owner.id, dueDate: day(14) })
  await api('customField.define', { definition: { key: 'job_level', classification: 'general', label: 'Job level', type: 'text', required: false, effectiveFrom: today, employeeRead: true, managerRead: true, retired: false, validation: { maxLength: 60 } } })
  await api('customField.write', { person: colleague.person, effectiveFrom: today, values: { job_level: 'Service' } })
  const compensation = await api('compensation.cycle', { name: 'Annual merit review', kind: 'merit', effectiveFrom: day(30), budget: '12000' })
  await api('compensation.budget', { cycle: compensation.id })
  await api('compensation.propose', { cycle: compensation.id, person: colleague.person, percent: '3', note: 'Annual merit review following the service delivery handover' })
  const folder = await api('company.folder', { name: 'Employee handbook', audience: { kind: 'everyone', id: null } })
  const sharedFile = await api('company.file', { folder: folder.id, title: 'Team induction checklist', file: { filename: 'induction.txt', base64: Buffer.from('Juniper induction checklist: meet your manager, review your employment record, and complete the team handover.').toString('base64') } })
  const protectedLeave = await api('protected.open', { person: colleague.person, title: 'Reviewed family leave', startDate: today, endDate: day(20), entitlementHours: '24', reviewNote: 'Employer reviewed the applicable leave policy and recorded the agreed entitlement.' })
  await api('protected.absence', { case: protectedLeave.id, startDate: today, endDate: today, hours: '4', note: 'Agreed intermittent family leave' })
  const report = await api('report.save', { definition: { name: 'Current workforce', columns: ['name', 'jobTitle', 'fte'], asOf: today, from: day(-30), to: today, status: 'active' } })
  const selfChange = await api('self.request', { kind: 'legalName', legalName: `${person.legalName} Williams` })
  await api('recordRow.write', { person: colleague.person, table: 'certifications', effectiveFrom: today, values: { name: 'Forklift license', issuer: 'State board', number: 'JF-FL-1047', issued_on: today, expires_on: day(365) } })
  const mover = await publishTemplate(h, undefined, { name: 'Role change follow-up', kind: 'mover', taskTitle: ['Confirm the new role with the team'], taskAssignee: ['hr'], taskDueDays: ['0'] })
  await api('change.chain', { requestType: 'job', template: mover.id, stepRole: ['hr'] })
  const change = await api('change.request', { person: colleague.person, effectiveFrom: day(30), reason: 'Quarterly development review', jobTitle: 'Senior Sales Specialist' })
  const compliance = await openComplianceFixtures(api, { owner, employees, today, acceptInvitation: h.acceptInvitation })
  const tax = await openTaxFixtures(h, { api, employee, today, day, taxTemplate })
  const levelReview = await api('level.preview', { kind: 'level', name: 'Connected reporting', permissions: ['reports.read'] })
  const level = await api('level.apply', { review: levelReview.id })
  const redirectUri = 'https://partner.example.test/callback'
  const client = await api('apiKey.issue', { name: 'Connected reporting app', credentialType: 'oauth_client', level: level.id,
    redirectUri, expiresAt: new Date(Date.now() + 7 * 86400000).toISOString() })
  const challenge = createHash('sha256').update('juniper-public-start-proof-verifier-value-0001').digest('base64url')
  const consent = new URLSearchParams({ client_id: client.id, redirect_uri: redirectUri, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'public-start' })
  const signatures = await openSignatureFixtures(api, owner, employee.person, folder.id)
  return {
    ...compliance,
    ...signatures,
    ...tax,
    texasNewHire: `/app/texas-new-hires/${employee.period}`,
    timesheet: `/app/time/sheets/${sheet}`,
    oauthConsent: `/app/oauth/authorize?${consent}`,
    builtinReport: `/app/reports/library/builtin-headcount?asOf=${today}`,
    builtinReportCsv: `/app/reports/library/builtin-headcount.csv?asOf=${today}`,
    builtinReportXlsx: `/app/reports/library/builtin-headcount.xlsx?asOf=${today}`,
    compensationEquity: `/app/compensation/equity?asOf=${today}&level=Service`,
    employeeCsv: '/app/exports/employees.csv?scope=organization&fields=name,jobTitle',
    employeeXlsx: '/app/exports/employees.xlsx?scope=organization&fields=name,jobTitle',
    employeeBundle: '/app/exports/employees.zip?scope=organization&fields=name,jobTitle&history=employment',
    performanceCycle: `/app/performance/${performance.id}`, performanceFile: `/app/performance/${performance.id}.json`,
    survey: `/app/surveys/${survey.id}`, surveyResults: `/app/surveys/${survey.id}/results`, surveyCsv: `/app/surveys/${survey.id}.csv`, surveyPlan: `/app/survey-plans/${plan.id}`,
    compensationCycle: `/app/compensation/${compensation.id}`, companyFile: `/app/company/files/${sharedFile.versionId}`,
    protectedDetail: `/app/protected-leave/${protectedLeave.id}`,
    customReport: `/app/reports/custom/${report.id}`, customReportCsv: `/app/reports/custom/${report.id}.csv`, customReportXlsx: `/app/reports/custom/${report.id}.xlsx`,
    selfChange: `/app/self-changes/${selfChange.id}`, recordReportFile: '/app/reports/tables/certifications.csv', change: `/app/changes/${change.id}`,
  }
}
