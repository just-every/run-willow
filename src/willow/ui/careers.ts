import type { Bindings } from '../../auth.server'
import { newId } from '../core'
import { employer } from '../employer'
import { careersOpening, careersOpenings } from '../hiring'
import { describeError, field, h, hidden, page } from './html'

const usd = new Intl.NumberFormat('en-US', {
 style: 'currency', currency: 'USD', maximumFractionDigits: 0,
})
const back = h`<p class="back"><a href="/careers">← Open positions</a></p>`
const brand = (name?: string) => ({ name: name ?? 'Careers', href: '/careers' })

export function postingPay(min: number, max: number, period: 'hour' | 'year') {
 return `${usd.format(min)}–${usd.format(max)} USD per ${period}`
}

export async function careersPage(env: Bindings) {
 const company = await employer(env)
 const openings = company ? await careersOpenings(env) : []
 return page('Careers', null, h`<h1>Careers</h1><h2>Open positions</h2>
 ${openings.length ? openings.map(job => h`<article class="card">
  <h3><a href="/careers/${job.id}">${job.name}</a></h3>
  <p>${job.location} · ${postingPay(job.payMin, job.payMax, job.payPeriod)}</p>
 </article>`) : h`<p>There are no open positions right now.</p>`}`,
 { publicBrand: brand(company?.name) })
}

type RefusedApplication = { code: string; status: number; fields?: Record<string, unknown> }
const applicationErrors: Record<string, string> = {
 invalid_input: 'Review your information and submit the application again.',
 input_too_large: 'Enter your name and email address only.',
 missing_name: 'Enter your full name.',
 too_long_name: 'Enter a name of 200 characters or fewer.',
 missing_contactEmail: 'Enter your email address.',
 invalid_email: 'Enter a valid email address.',
 too_long_contactEmail: 'Enter an email address of 254 characters or fewer.',
 invalid_submission: 'Review your information and submit the refreshed application form.',
 submission_conflict: 'This form has already been submitted. Use the refreshed form below to send a separate application.',
}

export async function careersOpeningPage(env: Bindings, id: string, refused?: RefusedApplication) {
 const [company, job] = await Promise.all([employer(env), careersOpening(env, id)])
 const publicBrand = brand(company?.name)
 if (!company || !job) return page('Opening unavailable', null,
  h`${back}<h1>Opening unavailable</h1><p>This position is no longer accepting applications.</p>`, { status: 404, publicBrand })
 const { name, contactEmail, submission: priorSubmission } = refused?.fields ?? {}
 const keepSubmission = refused && !['submission_conflict', 'invalid_submission'].includes(refused.code)
 const submission = (keepSubmission && typeof priorSubmission === 'string' && priorSubmission.slice(0, 36)) || newId()
 return page(job.name, null, h`${back}<h1>${job.name}</h1>
 <p>${job.location} · ${postingPay(job.payMin, job.payMax, job.payPeriod)}</p>
 <section class="card"><h2>About the role</h2>${job.description.split(/\n\s*\n/).map(paragraph => h`<p>${paragraph}</p>`)}</section>
 <section class="card"><h2>Apply for this position</h2>
  ${refused && h`<p class="flash error" role="alert">${applicationErrors[refused.code] ?? describeError(refused.code)}</p>`}
  <form method="post" action="/careers/${job.id}">
   ${hidden('submission', submission)}
   ${field('Full name', 'name', { value: typeof name === 'string' ? name.slice(0, 200) : '' })}
   ${field('Email address', 'contactEmail', { type: 'email', value: typeof contactEmail === 'string' ? contactEmail.slice(0, 254) : '' })}
   <button type="submit">Submit application</button>
  </form>
 </section>`, { publicBrand, status: refused?.status })
}

export async function careersReceiptPage(env: Bindings) {
 const company = await employer(env)
 return page('Application received', null, h`<h1>Application received</h1>
 <p>Thank you for applying. The hiring team has received your application.</p>
 ${back}`, { publicBrand: brand(company?.name) })
}
