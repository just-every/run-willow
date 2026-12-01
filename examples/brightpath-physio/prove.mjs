import assert from 'node:assert/strict'
import { harness } from '../../tests/willow/harness.mjs'
import { clinics, configureBrightpath, welcome, workflow } from './configure.mjs'

const h = await harness()
try {
  await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Brightpath Owner' } })
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const api = (path, body) => h.api(path, owner, body)
  const { today, locations, template } = await configureBrightpath(api)
  assert.deepEqual(Object.keys(locations), clinics)
  const home = await h.raw('/app', { cookie: owner })
  assert.ok((await home.text()).includes(welcome.body))

  const join = (name, email, clinic, value, status = 200) => h.api('joiner.start', owner, {
    legalName: name, workEmail: email, locationId: locations[clinic], jobTitle: 'Physiotherapist',
    template, startDate: today, employmentType: 'full_time',
    customValues: value ? { clinical_specialty: value } : {},
  }, status)
  await join('Kai Dawson', 'kai@example.test', 'Horsforth', null, 400)
  const jo = await join('Jo Blake', 'jo@example.test', 'Headingley', 'sports_rehab')
  await join('Amira Patel', 'amira@example.test', 'Horsforth', 'neuro_rehab')
  const fields = 'directoryField=clinical_specialty'
  const all = await api(`people?${fields}`)
  assert.equal(all.length, 2)
  assert.deepEqual(all.find(row => row.id === jo.person).customFields, { clinical_specialty: 'sports_rehab' })
  const query = `${fields}&directoryValue=Sports+rehabilitation`
  assert.deepEqual((await api(`people?${query}`)).map(row => row.id), [jo.person])
  const list = await h.raw(`/app/people?${query}`, { cookie: owner })
  assert.match(await list.text(), /<td[^>]*>Sports rehabilitation<\/td>/)
  const exported = await h.raw(`/app/exports/employees.csv?scope=organization&fields=name,custom.clinical_specialty&${query}`, { cookie: owner })
  assert.equal(exported.status, 200)
  const csv = await exported.text()
  assert.match(csv, /"Jo Blake","sports_rehab"\r\n/)
  assert.doesNotMatch(csv, /Amira Patel/)
  const { tasks } = await api(`cases/${jo.case}`)
  const check = tasks.find(task => task.title === workflow.taskTitle[0])
  const due = new Date(`${today}T00:00:00Z`)
  due.setUTCDate(due.getUTCDate() - 2)
  assert.equal(check.dueDate, due.toISOString().slice(0, 10))
  assert.equal(check.assignee, 'hr')
  assert.equal(check.evidenceRequired, true)
  await h.api('task.complete', owner, { task: check.id }, 400)
  await api('task.complete', { task: check.id, evidence: 'Fictional registration verification reference BP-DEMO-01' })
  assert.equal((await api(`cases/${jo.case}`)).tasks.find(task => task.id === check.id).status, 'done')
  console.log('Brightpath example passed: company copy, four clinics, specialty creation/search/export and joiner evidence.')
} finally {
  await h.close()
}
