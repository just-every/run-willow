import assert from 'node:assert/strict'
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { publishTemplate } from './publish-template.mjs'

export async function federalW4(h, { owner, payroll, manager, other, managerPerson, today, nextDay }) {
  const recipe = {
    kind: 'joiner', name: 'US employee onboarding',
    taskTitle: ['Confirm start', 'Complete federal W-4'],
    taskAssignee: ['employee', 'employee'],
    taskDueDays: ['0', '0'], taskAction: ['', 'federal_w4'],
    taskRules: [{}, { dependencies: [1] }],
  }
  const template = await publishTemplate(h, owner, recipe)
  const address = '42 Invented Avenue'
  const ssn = '900-12-3456' // Deliberately outside the SSN range assigned by SSA.
  const joiner = await h.api('joiner.start', owner, {
    template: template.id, legalName: 'Taylor Sample', workEmail: 'taylor.w4@example.com',
    startDate: today, employmentType: 'full_time', jobTitle: 'Assistant', managerPersonId: managerPerson,
  })
  await h.api('access.give', owner, { person: joiner.person })
  const employee = await h.signIn('taylor.w4@example.com', { requested: true })
  const caseUrl = `/app/cases/${joiner.case}`, path = `/app/tax-forms/${joiner.case}`
  const metadata = cookie => h.api(`tax-forms/${joiner.case}`, cookie)
  const { formYear } = await metadata(employee)
  const values = {
    case: joiner.case, formYear: String(formYear), firstName: 'Taylor', lastName: 'Sample',
    address, cityStateZip: 'Example City, TX 75000', ssn, filingStatus: 'single',
    extraWithholding: '25.50', declare: 'yes', signature: 'Taylor Sample',
  }

  const task = (await h.api('tasks', employee)).find(task => task.href === path)
  assert.ok(task && task.blockedBy.length === 1, 'the employee’s onboarding tasks link to the W-4')
  const page = await h.raw(caseUrl, { cookie: employee })
  assert.ok((await page.text()).includes(path))
  await h.api('w4.sign', employee, values, 409)
  await h.api('tax-forms/' + joiner.case, payroll, undefined, 404)
  await h.api('task.complete', employee, { task: task.blockedBy[0].id })
  assert.match(await (await h.raw(path, { cookie: employee })).text(), /Under penalties of perjury/)
  await h.api('task.complete', employee, { task: task.id }, 409)
  await h.api('w4.sign', manager, values, 404)
  await h.api('w4.sign', employee, { ...values, declare: 'no' }, 400)

  assert.equal((await h.submit('w4.sign', employee, values, path)).searchParams.get('notice'), 'Saved.')
  const [first] = (await metadata(employee)).versions
  assert.equal(first.version, 1)
  assert.equal(first.receivedAt, null)
  assert.equal((await h.api('cases/' + joiner.case, employee)).tasks.find(entry => entry.id === task.id).status, 'done')
  assert.ok((await h.api('tax-forms', payroll)).some(row => row.id === joiner.case))
  const pending = (await h.api('work', payroll)).items.find(row => row.path === path)
  assert.equal(pending.kind, 'w4-receipt')
  assert.ok(!(await h.api('work', manager)).items.some(row => row.path === path))
  const firstPdf = await download(h, first.pdf, employee)
  assert.deepEqual(await download(h, first.pdf, payroll), firstPdf)
  const pdf = await PDFDocument.load(firstPdf)
  assert.equal(pdf.getForm().getFields().length, 0, 'the signed copy has no editable form fields')
  const pageStreams = pdf.getPage(0).node.Contents().asArray().map(ref => pdf.context.lookup(ref))
  const signatureHex = Buffer.from(values.signature).toString('hex').toUpperCase()
  assert.ok(pageStreams.some(stream => stream instanceof PDFRawStream &&
    Buffer.from(decodePDFRawStream(stream).decode()).toString('ascii').includes(`<${signatureHex}>`)))

  await h.api('w4.receive', manager, { version: first.id, effectiveOn: today }, 403)
  assert.equal((await h.submit('w4.receive', payroll, { version: first.id, effectiveOn: today }, path)).searchParams.get('notice'), 'Saved.')
  assert.ok((await metadata(employee)).versions[0].receivedAt)
  assert.ok(!(await h.api('work', payroll)).items.some(row => row.path === path))
  const upgrade = await publishTemplate(h, owner, { ...recipe, family: template.family })
  assert.equal((await h.api('cases/' + joiner.case, employee)).template.id, template.id)
  const review = await h.api('case.upgrade.preview', owner, { case: joiner.case, template: upgrade.id })
  await h.api('case.upgrade', owner, { review: review.id })
  assert.equal((await h.api('cases/' + joiner.case, employee)).tasks.find(entry => entry.id === task.id).status, 'done')
  assert.deepEqual(await download(h, first.pdf, employee), firstPdf)
  await h.api('case.complete', owner, { case: joiner.case })

  const replacement = await h.api('w4.sign', employee, { ...values, previous: first.id, extraWithholding: '60' })
  await h.api('w4.sign', employee, { ...values, previous: first.id }, 409)
  assert.equal(replacement.version, 2)
  assert.notDeepEqual(await download(h, replacement.pdf, employee), firstPdf)
  assert.deepEqual(await download(h, first.pdf, employee), firstPdf)
  const [current, prior] = (await metadata(employee)).versions
  assert.equal(current.receivedAt, null, 'a replacement starts without the old receipt')
  assert.equal(prior.effectiveOn, today)
  assert.equal((await h.api('w4.receive', payroll, { version: first.id, effectiveOn: nextDay }, 409)).error, 'w4_version_changed')
  await h.api('w4.receive', payroll, { version: current.id, effectiveOn: nextDay })
  assert.deepEqual((await metadata(employee)).versions.map(row => row.effectiveOn), [nextDay, today])
  const employeePage = await (await h.raw(path, { cookie: employee })).text()
  assert.match(employeePage, /Download version 2 PDF/)
  const displayedDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium' }).format(new Date(nextDay))
  assert.ok(employeePage.includes(displayedDate), 'the employee can see the version’s recorded effective date')

  for (const cookie of [manager, other]) {
    assert.ok(!(await h.api('tax-forms', cookie)).some(row => row.id === joiner.case))
    assert.equal((await h.raw(path, { cookie })).status, 404)
    await h.api('tax-forms/' + joiner.case, cookie, undefined, 404)
    for (const version of [first, current]) assert.equal((await h.raw(version.pdf, { cookie })).status, 404)
  }
  assert.equal((await h.raw(current.pdf)).status, 303)
  for (const response of [await metadata(employee), await h.api('audit', owner), await h.api('cases/' + joiner.case, manager)]) {
    assert.doesNotMatch(JSON.stringify(response), /900-12-3456|42 Invented Avenue/)
  }
  return { case: joiner.case, employee, template: upgrade.id, versions: [first.id, current.id], privateValues: [ssn, address] }
}

export async function download(h, path, cookie) {
  const response = await h.raw(path, { cookie })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/pdf')
  assert.match(response.headers.get('content-disposition'), /^attachment/)
  assert.match(response.headers.get('cache-control'), /no-store/)
  return Buffer.from(await response.arrayBuffer())
}
