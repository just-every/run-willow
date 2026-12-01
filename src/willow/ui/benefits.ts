import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { BENEFITS_PATH, benefitEnrollments } from '../benefits/enrollment'
import { formatDate } from '../dates'
import { field, form, h, hidden, page, select } from './html'

const STATUS = {
  awaiting_election: 'Awaiting election',
  overdue: 'Enrollment overdue',
  closed: 'Enrollment closed',
  waived: 'Coverage waived',
  pending_confirmation: 'Election recorded · Pending carrier confirmation',
  confirmed: 'Carrier confirmation recorded',
}

export async function benefitsPage(env: Bindings, actor: Actor, url: URL) {
  const data = await benefitEnrollments(env, actor)
  return page('Benefits', actor, h`<h1>Benefits</h1>
    ${data.mayManage ? h`<section class="card"><h2>Offer a plan to a new hire</h2>
      ${data.eligible.length ? form('benefits.offer', BENEFITS_PATH, [
        select('New hire', 'period', data.eligible.map(hire => ({ value: hire.period, label: `${hire.name} · starts ${formatDate(hire.startDate)}` }))),
        field('Plan name', 'plan'), field('Enrollment deadline', 'deadline', { type: 'date', value: actor.today }),
      ], 'Offer plan') : h`<p>There are no eligible hires without an offer.</p>`}</section>` : ''}
    <h2>${data.mayManage ? 'Enrollment records' : 'Your enrollment'}</h2>
    ${data.offers.length ? data.offers.map(offer => h`<section class="card" id="enrollment-${offer.id}">
      <h3>${offer.plan}${data.mayManage ? ` · ${offer.name}` : ''}</h3>
      <dl class="facts"><dt>Enrollment deadline</dt><dd>${formatDate(offer.deadline)}</dd>
      <dt>Status</dt><dd>${STATUS[offer.status]}</dd>
      ${offer.confirmation ? h`<dt>Coverage start reported by the carrier</dt><dd>${formatDate(offer.confirmation.coverageStart)}</dd>
        ${offer.confirmation.reference ? h`<dt>Carrier reference</dt><dd>${offer.confirmation.reference}</dd>` : ''}` : ''}</dl>
      ${offer.mayRespond ? form('benefits.respond', BENEFITS_PATH, [
        hidden('offer', offer.id), select('Your choice', 'choice', [
          { value: 'elect', label: 'Elect coverage' }, { value: 'waive', label: 'Waive coverage' },
        ], '', { blank: 'Choose an option' }),
      ], 'Submit choice') : ''}
      ${offer.mayConfirm ? form('benefits.confirm', BENEFITS_PATH, [
        hidden('offer', offer.id), field('Carrier confirmation reference', 'reference'),
        field('Coverage start from carrier', 'coverageStart', { type: 'date' }),
      ], 'Record carrier confirmation') : ''}</section>`) : h`<p>No benefits offers are available to you.</p>`}`,
    { current: BENEFITS_PATH, url })
}
