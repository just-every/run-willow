import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { BENEFITS_PATH } from '../benefits/access'
import { benefitsChange, benefitsFile, benefitsList } from '../benefits/records'
import { formatDate } from '../dates'
import { personNames } from '../people'
import { area, field, fileField, form, h, hidden, page, select, table } from './html'

const events = { marriage: 'Marriage', birth: 'Birth' }
const statusLabels = {
  pending: 'Pending HR review',
  rejected: 'Declined by HR',
  recorded_unconfirmed: 'Recorded, not confirmed',
  carrier_confirmed: 'Carrier confirmed',
}

function coverageFields(dateLabel: string) {
  return [
    field('Dependent full name', 'dependentName'),
    field('Dependent date of birth', 'dependentBirthDate', { type: 'date' }),
    field('Carrier', 'carrier'),
    field('Plan', 'plan'),
    field(dateLabel, 'effectiveDate', { type: 'date' }),
  ]
}

export async function benefitsPage(env: Bindings, actor: Actor, url: URL) {
  const [changes, names] = await Promise.all([benefitsList(env, actor), personNames(env)])
  return page('Benefits', actor, h`<h1>Benefits</h1>
<section class="card"><h2>Life-event coverage requests</h2>
${changes.length ? table(['Employee', 'Life event', 'Effective date', 'Status'], changes.map(change => [
    names.get(change.personId) ?? change.personId,
    h`<a href="${BENEFITS_PATH}/${change.id}">${events[change.eventType]}</a>`,
    formatDate(change.effectiveDate), statusLabels[change.status],
  ])) : h`<p class="muted">No life-event coverage requests.</p>`}</section>
${actor.personId ? h`<section class="card private"><h2>Report a life event</h2>
<p>Request to add a spouse or child to your plan. Your evidence is visible to you and authorized HR reviewers.</p>
${form('benefits.request', `${BENEFITS_PATH}/{id}`, [
    select('Life event', 'eventType', Object.entries(events).map(([value, label]) => ({ value, label }))),
    field('Date of marriage or birth', 'eventDate', { type: 'date' }),
    ...coverageFields('Requested coverage effective date'),
    fileField('Private life-event evidence (up to 1 MB)', 'file', { required: true }),
  ], 'Submit coverage request', { multipart: true })}</section>` : ''}`, { current: BENEFITS_PATH, url })
}

export async function benefitsChangePage(env: Bindings, actor: Actor, id: string, url: URL) {
  const file = url.searchParams.get('file')
  if (file !== null) return benefitsFile(env, actor, id, file)
  const [change, names] = await Promise.all([benefitsChange(env, actor, id), personNames(env)])
  const here = `${BENEFITS_PATH}/${id}`
  return page('Dependent coverage request', actor, h`<p class="back"><a href="${BENEFITS_PATH}">← Benefits</a></p>
<h1>Dependent coverage request</h1>
<section class="card private"><h2>Election</h2>
<dl class="facts"><dt>Employee</dt><dd>${names.get(change.personId) ?? change.personId}</dd>
<dt>Life event</dt><dd>${events[change.eventType]} · ${formatDate(change.eventDate)}</dd>
<dt>Change</dt><dd>Add ${change.dependentName}</dd>
<dt>Dependent date of birth</dt><dd>${formatDate(change.dependentBirthDate)}</dd>
<dt>Carrier</dt><dd>${change.carrier}</dd><dt>Plan</dt><dd>${change.plan}</dd>
<dt>Coverage effective date</dt><dd>${formatDate(change.effectiveDate)}</dd>
<dt>Status</dt><dd>${statusLabels[change.status]}</dd>
${change.confirmationReference ? h`<dt>Carrier reference</dt><dd>${change.confirmationReference}</dd>` : ''}
${change.comment ? h`<dt>HR decision comment</dt><dd>${change.comment}</dd>` : ''}</dl>
<ul>${change.files.map(file => h`<li><a href="${here}?file=${file.kind}">${file.kind === 'evidence' ? 'Download life-event evidence' : 'Download carrier confirmation'} (${file.filename})</a></li>`)}</ul></section>
${change.mayReview && change.status === 'pending' ? h`<section class="card"><h2>Review election</h2><p>Approval records the election and leaves carrier confirmation pending.</p>
${form('self.decide', here, [hidden('change', id), select('Decision', 'decision', [
    { value: 'approve', label: 'Approve' }, { value: 'reject', label: 'Decline' },
  ]), area('Comment', 'comment')], 'Record decision')}</section>` : ''}
${change.mayReview && change.status === 'recorded_unconfirmed' ? h`<section class="card private"><h2>Attach carrier confirmation</h2>
<p>Check that the carrier’s confirmation identifies this employee, then enter the dependent and coverage details from the receipt.</p>
${form('benefits.confirm', here, [hidden('change', id), ...coverageFields('Carrier-confirmed effective date'),
    field('Carrier confirmation reference', 'reference'), fileField('Carrier confirmation (up to 1 MB)', 'file', { required: true }),
  ], 'Record carrier confirmation', { multipart: true })}</section>` : ''}`, { current: BENEFITS_PATH, url })
}
