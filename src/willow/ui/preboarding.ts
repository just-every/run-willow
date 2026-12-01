import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { applicantRecordsList } from '../eeo-applicants'
import { PRIVATE_LABELS } from '../people'
import { CONTACT_FIELDS, contactReview, packets, packetTypes, type packetInvitation } from '../preboarding'
import type { ContactField } from '../preboarding/types'
import { area, checks, field, form, h, hidden, page, select, table } from './html'

const PATH = '/app/preboarding'
const STATUS = {
  awaiting: 'Awaiting contact details',
  submitted: 'Ready for HR review',
  returned: 'Corrections requested',
  approved: 'Contact details approved',
}
const contactLabels = (fields: readonly ContactField[]) => fields.map(field => PRIVATE_LABELS[field]).join(', ')

export async function preboardingPage(env: Bindings, actor: Actor, url: URL) {
 const [rows, types] = await Promise.all([packets(env, actor), packetTypes(env, actor)])
 return page('Preboarding', actor, h`<h1>Preboarding</h1><p>Send a packet to the hire’s personal email. Review the required contact details before starting employment.</p>
 <section class="card"><h2>Send an invitation</h2>${form('preboarding.send', PATH, [
   field('Hire name', 'name'), field('Personal email', 'email', { type: 'email' }),
   select('Role and work state', 'packetType', types.map(type => ({ value: type.id, label: `${type.role} · ${type.workState}` })), '', { required: false, blank: 'Voluntary self-identification only' }),
   field('Expires at start of date (employer time)', 'expiresOn', { type: 'date', required: false, hint: 'Leave blank for 14 days. Choose no more than 30 days ahead.' }),
 ], 'Send private invitation')}</section>
 <section class="card"><h2>Packets</h2>${rows.length ? table(['Hire', 'Role and state', 'Invitation', 'Contact details', 'Self-identification', 'Delivery', 'Actions'], rows.map(row => [
   row.name, row.contacts ? `${row.contacts.role} · ${row.contacts.workState}` : '—',
   row.status === 'active' && !row.linkAvailable ? 'Link needs replacement' : row.status,
   row.contacts ? STATUS[row.contacts.status] : '—', row.step, row.delivery.status, h`
   ${can(actor, 'eeo.individual') ? h`<a href="/app/eeo/preboarding/${row.id}">EEO record</a>` : ''}
   ${row.status === 'active' ? [
     row.contacts && can(actor, 'people.private') ? h`<a href="${PATH}/${row.id}">Review contact details</a>` : '',
     !row.contacts || row.contacts.status === 'approved' ? h`<a href="/app/people?preboarding=${row.id}">Start employment</a>` : '',
     form('preboarding.withdraw', PATH, hidden('packet', row.id), 'Withdraw invitation', { secondary: true }),
   ] : ''}`,
 ])) : h`<p>No packets have been sent.</p>`}</section>
 <section class="card"><h2>Role and work state requirements</h2>
 ${types.length ? table(['Role', 'Work state', 'Required contact details'], types.map(type => [type.role, type.workState, contactLabels(type.requiredFields)])) : ''}
 <p>Save a role and two-letter work state to set the requirements for future invitations. Saving an existing combination updates it.</p>
 ${form('preboarding.packetType', PATH, [field('Role', 'role'), field('Work state', 'workState', { hint: 'Use the two-letter state code, for example WA.' }),
   checks('Required contact details', 'requiredFields', CONTACT_FIELDS.map(value => ({ value, label: PRIVATE_LABELS[value] }))),
 ], 'Save requirements')}</section>`, { current: PATH, url })
}

export async function preboardingReviewPage(env: Bindings, actor: Actor, url: URL, id: string) {
 const review = await contactReview(env, actor, id)
 const route = `${PATH}/${id}`
 const decision = [hidden('packet', id), hidden('revision', review.revision)]
 return page('Review contact details', actor, h`<p class="back"><a href="${PATH}">← Preboarding</a></p>
 <h1>Review contact details for ${review.name}</h1><p>${review.role} · ${review.workState}</p>
 <section class="card"><h2>${STATUS[review.status]}</h2>
 ${review.status === 'awaiting' ? h`<p>Waiting for the hire to provide ${contactLabels(review.requiredFields)}.</p>` : table(
   ['Required field', 'Submitted value'], review.requiredFields.map(field => [PRIVATE_LABELS[field], review.details[field]]))}
 ${review.status === 'submitted' ? [
   form('preboarding.contacts.decide', route, [...decision, hidden('decision', 'approve')], 'Approve contact details'),
   form('preboarding.contacts.decide', route, [...decision, hidden('decision', 'return'), area('What should the hire correct?', 'correction')], 'Request corrections', { secondary: true }),
 ] : ''}
 ${review.correction ? h`<p>${review.correction}</p>` : ''}
 ${review.status === 'approved' ? h`<p><a href="/app/people?preboarding=${id}">Start employment</a></p>` : ''}
 </section>`, { current: PATH, url })
}

type HireContacts = NonNullable<Awaited<ReturnType<typeof packetInvitation>>['contacts']>
const FIELD_TYPES = { personal_email: 'email', phone: 'tel', address: 'text', emergency_contact: 'text' }

export function contactStepSection(contacts: HireContacts, path: string) {
 return h`<p>${contacts.role} · ${contacts.workState}</p>
 <section class="card"><h2>Required contact details</h2>
 ${contacts.status === 'awaiting' ? h`<p>HR will review these details for your employee record.</p>` : h`<p>${STATUS[contacts.status]}</p>`}
 ${contacts.correction ? h`<p>${contacts.correction}</p>` : ''}
 ${contacts.status === 'approved' ? table(['Field', 'Approved value'], contacts.requiredFields.map(key => [PRIVATE_LABELS[key], contacts.details[key]]))
   : h`<form method="post" action="${path}">${hidden('step', 'contacts')}
     ${contacts.requiredFields.map(key => field(PRIVATE_LABELS[key], key, { type: FIELD_TYPES[key], value: contacts.details[key] ?? '' }))}
     <button type="submit">Send contact details for review</button></form>`}
 </section>`
}

export async function applicantRecordsPage(env: Bindings,actor: Actor,url: URL) {
 const rows=await applicantRecordsList(env,actor)
 return page('Closed application EEO records',actor,h`<p class="back"><a href="/app/eeo/person">← EEO compliance</a></p><h1>Closed application EEO records</h1><p>Only closed applications outside your current hiring teams appear. Reads of individual answers are audited.</p><section class="card">${rows.length ? table(['Applicant','Opening','Outcome','EEO record'],rows.map(row=>[row.name,row.opening,row.outcome,h`<a href="/app/eeo/applicants/${row.id}">Open EEO record</a>`])) : h`<p>No eligible closed application records.</p>`}</section>`,{current:'/app/eeo/person',url})
}
