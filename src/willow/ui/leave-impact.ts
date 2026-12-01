import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { WillowError } from '../core'
import { describeError } from './errors'
import { formatDate, hours } from '../dates'
import type { RateSpan } from '../leave-policy/impact'
import { readPolicyReview } from '../leave-policy/review'
import { form, h, hidden, page, table } from './html'
import { TYPE_LABELS } from './labels'

const REASONS: Record<string, string> = {
  policy_unavailable: 'No approved version',
  employment_type: 'Employment type excluded',
  waiting_period: 'Waiting period',
  missing_terms: 'Employment terms missing',
  missing_schedule: 'Working schedule missing',
  accrual_backlog: 'Accrual cursor is more than a year behind the review',
}
const dateRange = (from: string, through: string) => from === through ? formatDate(from) : `${formatDate(from)} – ${formatDate(through)}`
const amount = (minutes: number | null) => minutes === null ? 'Unavailable' : `${hours(minutes)} h`

export async function leaveImpactPage(env: Bindings, actor: Actor, url: URL, id: string) {
  const back = h`<p class="back"><a href="/app/settings#leave-policies">← Leave policies</a></p>`
  const review = await readPolicyReview(env, actor, id).catch(error => {
    if (error instanceof WillowError && error.code === 'policy_review_stale') return null
    throw error
  })
  if (!review) return page('PTO review expired', actor, h`${back}<h1>Run a fresh PTO review</h1><p>${describeError('policy_review_stale')}</p>`,
    { current: '/app/settings', url, status: 409 })
  const timeline = (spans: RateSpan[]) => h`<ul>${spans.map(span => h`<li>${dateRange(span.from, span.through)} · ${span.eligible ? 'Eligible' : REASONS[span.reason!] ?? 'Ineligible'}
    ${span.locationId ? h` · ${review.locationNames[span.locationId]}` : ''}${span.scheduleId ? h` · ${amount(span.weeklyMinutes)}/week` : ''}
    ${span.eligible ? h`<br>${amount(span.annualMinutes)}/year · ${span.cadence === 'range' ? 'Credit at the end of the range' : `${span.cadence} credits`}
      ${span.capMinutes === null ? '' : h` · ${amount(span.capMinutes)} balance cap`}
      ${span.carryoverCapMinutes === null ? '' : h` · ${amount(span.carryoverCapMinutes)} carryover cap`}
      ${span.carryoverExpiresOn ? h` · carryover usable through ${span.carryoverExpiresOn}` : ''}` : ''}</li>`)}</ul>`
  const outcome = (side: typeof review.people[number]['current']) => h`
    <p>${side.policyVersion === null ? 'No approved version' : `Version ${side.policyVersion}`}</p>
    ${timeline(side.timeline)}
    <dl><dt>Accrual credited in range</dt><dd>${amount(side.accrualMinutes)}</dd>
    <dt>Earned pending credit</dt><dd>${amount(side.pendingMinutes)}</dd>
    <dt>Carryover pool remaining at end</dt><dd>${amount(side.carryoverMinutes)}</dd>
    <dt>Vested balance at end</dt><dd>${amount(side.vestedMinutes)}</dd></dl>
    ${side.carryover.length ? h`<ul>${side.carryover.map(event => h`<li>${formatDate(event.date)} · ${event.event === 'clamp'
      ? h`Carried ${amount(event.carryoverMinutes)} into the new year. ${amount(event.removedMinutes)} removed.`
      : h`Carryover expiry adjustment of ${amount(-event.expiredMinutes)}.`}</li>`)}</ul>` : ''}`
  const title = `PTO impact preview for ${review.name}`
  const body = h`${back}<h1>${title}</h1>
    <section class="card"><h2>Draft version ${review.draftVersion}</h2><p>${review.draftSummary}</p><p>Allowed negative balance is ${amount(review.negativeLimitMinutes)}.</p>
    <p>Projection for ${dateRange(review.from, review.through)}. Reviewed ${review.periodCount} employment periods.</p>
    <p>Signed-off accounts use recorded balances, dated leave use and their assigned versions. The proposed column models applying the draft to unposted dates in this range. For a switch from manual accrual to scheduled credits, the preview credits earlier unposted days before the switch. Periods without a signed-off account start at zero for this estimate. Vested balances exclude pending reservations.</p>
    <p>New accounts use the latest approved version. Existing accounts keep their assigned versions and ledger entries.</p>
    ${review.people.length ? table(['Employee and employment period', 'Current policy', 'Draft policy'], review.people.map(person => [
      h`<strong>${person.name}</strong><br>${TYPE_LABELS[person.employmentType] ?? person.employmentType}<br>
        Started ${formatDate(person.startDate)}${person.endDate ? h`<br>Ends ${formatDate(person.endDate)}` : ''}
        ${person.accruedThrough && person.openingStatus === 'approved' ? h`<br>Accrued through ${formatDate(person.accruedThrough)}`
          : h`<br>${person.openingStatus === 'proposed' ? 'Opening balance awaiting sign-off' : 'No signed-off account'}`}
        ${person.issues.map(issue => h`<br>${REASONS[issue]}`)}`,
      outcome(person.current), outcome(person.proposed),
    ])) : h`<p>No employee impact or missing employment inputs were found for these dates.</p>`}
    ${actor.owner ? form('policy.approve', '/app/settings', [hidden('version', review.version), hidden('review', id)], 'Approve reviewed version')
      : h`<p>The owner can open this review from Leave policies in Settings to approve the draft.</p>`}</section>`
  return page(title, actor, body, { current: '/app/settings', url })
}
