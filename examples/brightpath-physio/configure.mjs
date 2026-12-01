// Call with an authenticated Willow JSON client (path, body?) in a fresh installation.
import { readFileSync } from 'node:fs'

const branding = JSON.parse(readFileSync(new URL('./branding.json', import.meta.url), 'utf8'))

export const clinics = ['Leeds City Centre', 'Headingley', 'Chapel Allerton', 'Horsforth']
export const welcome = {
  title: 'Welcome to Brightpath Physio',
  body: 'Our 30 practitioners work across four Leeds clinics. Use People to find colleagues by clinical specialty and check your joiner tasks before your first clinic session.',
}
export const specialty = {
  key: 'clinical_specialty', label: 'Clinical specialty', classification: 'general',
  type: 'select', required: true, employeeRead: true, managerRead: true, retired: false,
  validation: { options: [
    { value: 'musculoskeletal', label: 'Musculoskeletal' },
    { value: 'sports_rehab', label: 'Sports rehabilitation' },
    { value: 'neuro_rehab', label: 'Neurological rehabilitation' },
    { value: 'pelvic_health', label: 'Pelvic health' },
  ] },
}
export const workflow = {
  kind: 'joiner', name: 'Practitioner onboarding', requiredFields: ['work_email'],
  taskTitle: ['Verify HCPC registration', 'Complete clinic induction'],
  taskAssignee: ['hr', 'employee'],
  taskDueDays: ['-2', '0'],
  taskEvidence: ['yes', 'no'],
}

export async function configureBrightpath(api) {
  if ((await api('me')).employer) throw Error('Use configureBrightpath in a fresh installation before configuring an employer.')
  await api('employer.configure', { name: branding.APP_NAME, timezone: 'Europe/London', country: 'GB', currency: 'GBP' })
  const { today } = await api('me')
  const locations = {}
  for (const name of clinics) locations[name] = (await api('location.create', { name, timezone: 'Europe/London' })).id
  await api('company.announce', { ...welcome, startsOn: today, pinned: true, audience: { kind: 'everyone', id: null } })
  await api('customField.define', { definition: { ...specialty, effectiveFrom: today } })
  const template = await api('template.create', workflow)
  const review = await api('template.preview', { template: template.id })
  await api('template.publish', { review: review.id })
  return { today, locations, template: template.id }
}
