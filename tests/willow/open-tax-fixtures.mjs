import assert from 'node:assert/strict'
import { publishTemplate } from './publish-template.mjs'

export async function openTaxFixtures(h, { api, employee, today, day, taxTemplate }) {
  const sign = async (memberApi, hire, firstName, lastName) => {
    const { formYear, canSign } = await memberApi(`tax-forms/${hire.case}`)
    assert.equal(canSign, true)
    return memberApi('w4.sign', {
      case: hire.case, formYear: String(formYear), firstName, lastName,
      address: '42 Invented Avenue', cityStateZip: 'Example City, TX 75000',
      ssn: '900-12-3456', filingStatus: 'single', declare: 'yes', signature: `${firstName} ${lastName}`,
    })
  }
  const current = await sign(api, employee, 'Amara', 'Okafor')
  const email = 'retained-w4@example.com'
  const former = await api('joiner.start', {
    template: taxTemplate, legalName: 'Reed Sample', workEmail: email,
    startDate: day(-30), employmentType: 'full_time', jobTitle: 'Service assistant',
  })
  const access = await api('access.give', { person: former.person })
  const signed = await h.withMember(access, async memberApi => sign(memberApi, former, 'Reed', 'Sample'))
  await api('w4.receive', { version: signed.id, effectiveOn: today })
  const original = await h.download(signed.pdf)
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
  assert.deepEqual(preview.blockers, [])
  assert.ok(preview.confirmable, 'The ended tax fixture is eligible for reviewed erasure')
  await api('erasure.confirm', { person: former.person, digest: preview.digest })
  const retained = (await api('retained')).records.find(row => row.store === 'w4_versions' && row.values.id === signed.id)
  assert.ok(retained?.pdf, 'The signed former employee PDF is in retained tax custody')
  assert.ok(original.equals(await h.download(retained.pdf)), 'The retained copy matches the signed PDF')
  return { w4Detail: `/app/tax-forms/${employee.case}`, w4File: current.pdf, retainedW4File: retained.pdf }
}
