import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { all, type Row } from '../core'
import { templates } from '../lifecycle'
import { EMPLOYMENT_TYPES } from '../people'
import { directory } from '../profile'
import { CONSENT } from '../sign/custody'
import { applicationOffers, hrOffer, offerDownload, offerState, offerTemplates } from '../sign/offers'
import { offerAvailable } from '../sign/offer-store'
import { downloadOfferPayload, offerPayload } from '../sign/offer-signatures'
import { area, field, form, h, hidden, page, select, tag } from './html'

const states: Record<string, string> = {
 draft: 'Ready for approval', invited: 'Awaiting candidate signature', accepted: 'Awaiting HR countersignature',
 signed: 'Signed', declined: 'Declined', withdrawn: 'Withdrawn', expired: 'Expired',
}

export async function offerSection(env: Bindings, actor: Actor, candidate: { id: string; stage: string; revision: number; closure: unknown }, openingName: string) {
 const offers = await applicationOffers(env, actor, candidate.id)
 const canStart = !candidate.closure && candidate.stage.trim().toLowerCase() === 'offer'
  && !offers.some(offer => ['draft', 'invited', 'accepted'].includes(offer.state) || offer.state === 'signed' && ['pending', 'approved'].includes(offer.proposalStatus))
 const history = offers.length ? h`<ul>${offers.map(offer => h`<li>${offer.canOpen ? h`<a href="/app/hiring/offers/${offer.id}">${offer.title}</a>` : offer.title} · ${states[offer.state]}
 ${offer.proposal ? h` · <a href="/app/proposals/${offer.proposal}">Joiner proposal</a>` : ''}</li>`)}</ul>` : ''
 if (!canStart) return offers.length ? h`<section class="card"><h2>Employment offers</h2>${history}</section>` : ''
 const [signatures, workflows, departments, locations, schedules, managers] = await Promise.all([
  offerTemplates(env, actor), templates(env), all<{ id: string; name: string }>(env, 'SELECT id,name FROM wl_departments ORDER BY name'),
  all<{ id: string; name: string }>(env, 'SELECT id,name FROM wl_locations ORDER BY name'), all<{ id: string; name: string }>(env, 'SELECT id,name FROM wl_schedules ORDER BY name'), directory(env, actor).then(people => people.filter(person => person.status === 'active')),
 ])
 const options = (rows: { id: string; name: string }[]) => rows.map(row => ({ value: row.id, label: row.name }))
 const joiners = workflows.filter(t => t.kind === 'joiner' && t.status === 'active')
 const blank = { required: false, blank: 'Select if applicable' }
 const optional = { required: false }
 return h`<section class="card"><h2>Employment offers</h2>${history}
 ${signatures.length && joiners.length ? form('hiring.offer.review','/app/hiring/offers/{id}', [
  hidden('application', candidate.id), hidden('revision', candidate.revision),
  select('Offer template', 'signatureTemplate', signatures.map(t => ({ value: t.id, label: `${t.title} · v${t.version}` }))),
  select('Joiner workflow', 'joinerTemplate', options(joiners)),
  field('Job title', 'jobTitle', { value: openingName }), field('Start date', 'startDate', { type: 'date' }),
  select('Employment type', 'employmentType', EMPLOYMENT_TYPES.map(value => ({ value, label: value.replaceAll('_', ' ') }))),
  select('Manager', 'managerPersonId', options(managers), '', blank),
  select('Location', 'locationId', options(locations), '', blank),
  select('Department', 'departmentId', options(departments), '', blank),
  select('Working schedule', 'scheduleId', options(schedules), '', blank),
  can(actor, 'pay.read') ? [
   select('Pay basis', 'payBasis', [{ value: 'salary', label: 'Salary' }, { value: 'hourly', label: 'Hourly' }], '', blank),
   field('Pay amount', 'payAmount', optional),
  ] : '',
  field('Work email', 'workEmail', { type: 'email', ...optional }), field('Phone', 'phone', { type: 'tel', ...optional }), area('Home address', 'address', '', false),
 ], 'Review offer PDF') : h`<p>Publish a joiner workflow and approve a <a href="/app/settings/signatures">signature template</a> with two signers, candidate name, job title, start date and a restricted filing category.</p>`}</section>`
}

export function signatureInputs(fields: Row[], signer: number) {
 const kinds = new Set(fields.filter(f => f.signer === signer).map(f => f.kind))
 return [
  field('Signature name', 'name'),
  kinds.has('initial') ? field('Initials', 'initial') : '',
  kinds.has('text') ? field('Signer text', 'text') : '',
 ]
}

export const offerConsent = () => h`<label class="check"><input type="checkbox" name="consent" required> ${CONSENT}</label>`

export async function hiringOfferPage(env: Bindings, actor: Actor, url: URL, id: string) {
 const row = await hrOffer(env, actor, id)
 const path = '/app/hiring/offers/' + id, candidatePath = '/app/hiring/applications/' + row.application_id
 const review = url.searchParams.get('review')
 if (url.searchParams.has('download')) {
  if (review) return downloadOfferPayload(env, row, actor, review)
  return offerDownload(env, actor, row, url.searchParams.get('download') === 'certificate')
 }
 const state = offerState(row), canSign = actor.id === row.hr_member && state === 'accepted' && await offerAvailable(env, row, 'accepted')
 const payload = review && canSign ? await offerPayload(env, row, actor, review) : null
 const canSend = actor.id === row.hr_member && state === 'draft' && await offerAvailable(env, row, 'draft')
 const revision = [hidden('offer', id), hidden('revision', row.revision)]
 const delivery: Record<string, string> = { accepted: 'Accepted by mail provider', development: 'Saved to the local outbox', failed: 'Delivery failed', refused: 'Delivery refused', uncertain: 'Delivery uncertain' }
 return page(row.title, actor, h`<p class="back"><a href="${candidatePath}">← ${row.name}</a></p><h1>${row.title}</h1>
 <section class="card"><p>${tag(states[state])}</p>
 ${row.delivery ? h`<p>Invitation delivery · ${delivery[row.delivery]}</p>` : ''}
 <p><a href="${path}?download=pdf">${state === 'signed' ? 'Download sealed PDF' : 'Download offer PDF'}</a></p>
 ${state === 'signed' ? h`<p><a href="${path}?download=certificate">Download signing certificate</a></p>` : ''}
 ${row.proposal_id ? h`<p><a href="/app/proposals/${row.proposal_id}">Open joiner proposal</a></p>` : ''}
 ${row.filed_version ? h`<p><a href="/app/files/document/${row.filed_version}">Open filed offer</a></p>` : ''}</section>
 ${canSend ? h`<section class="card"><h2>Approve and send</h2><p>Review the exact PDF. The invitation goes to ${row.contact_email}. You will countersign after the candidate.</p>
 ${form('hiring.offer.send', path, [hidden('offer', id), hidden('digest', row.approved_sha256),
  field('Days to sign', 'expiryDays', { type: 'number', value: 14 }),
  h`<label class="check"><input type="checkbox" name="approved" required> I approve this exact PDF for sending.</label>`], 'Approve and send offer')}</section>` : ''}
 ${canSign ? h`<section class="card"><h2>Countersign</h2>${payload
  ? h`<p><a href="${path}?review=${review}&amp;download=pdf">Download exact document to sign</a></p>
  ${form('hiring.offer.sign', path, [revision, hidden('payload', review), hidden('digest', payload.sha256), offerConsent()], 'Countersign exact document')}`
  : form('hiring.offer.prepare', path + '?review={id}', [revision, signatureInputs(JSON.parse(row.fields_json), 1)], 'Review countersignature')}</section>` : ''}
 ${['draft','invited','accepted'].includes(state) ? h`<section class="card">${form('hiring.offer.withdraw', path, revision, 'Withdraw offer', { secondary: true })}</section>` : ''}`,
 { current: '/app/hiring', url, signing: true })
}
