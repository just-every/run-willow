import { formatMoney } from '../money'
import type { careersOpening, careersOpenings } from '../hiring'
import { field, h, hidden, page } from './html'

type Vacancy = Awaited<ReturnType<typeof careersOpening>>['opening']

function payRange(job: Vacancy) {
 const minimum = formatMoney(job.posting_pay_min_cents, 'USD')
 const maximum = formatMoney(job.posting_pay_max_cents, 'USD')
 const unit = job.posting_pay_basis === 'hourly' ? 'per hour' : 'per year'
 return `${minimum}–${maximum} USD ${unit}`
}

export function careersListPage({ company, openings }: Awaited<ReturnType<typeof careersOpenings>>, submitted: boolean) {
 return page('Careers', null, h`<h1>Careers at ${company}</h1>
 ${submitted ? h`<p class="flash" role="status">Application received.</p>` : ''}
 <h2>Open positions</h2>
 ${openings.length ? openings.map(job => h`<section class="card">
  <h3><a href="/careers/${job.id}">${job.name}</a></h3>
  <p>${job.posting_location} · ${job.posting_employment_type}</p>
  <p>${payRange(job)}</p>
 </section>`) : h`<p>There are no open positions right now.</p>`}`, { brand: { name: company, href: '/careers' } })
}

export function careersOpeningPage({ company, opening: job }: Awaited<ReturnType<typeof careersOpening>>, submission: string) {
 return page(job.name, null, h`<p class="back"><a href="/careers">← Open positions</a></p><h1>${job.name}</h1>
 <dl><dt>Department</dt><dd>${job.posting_department}</dd><dt>Location</dt><dd>${job.posting_location}</dd>
 <dt>Employment type</dt><dd>${job.posting_employment_type}</dd><dt>Pay range</dt><dd>${payRange(job)}</dd></dl>
 <section class="card"><h2>About the role</h2>${job.posting_description.split(/\r?\n/).filter(line => line.trim()).map(line => h`<p>${line}</p>`)}</section>
 <section class="card"><h2>Apply for this opening</h2>
 <form method="post" action="/careers/${job.id}">
  ${hidden('submission', submission)}
  ${field('Full name', 'name')}
  ${field('Contact email', 'contactEmail', { type: 'email' })}
  <button type="submit">Submit application</button>
 </form></section>`, { brand: { name: company, href: '/careers' } })
}
