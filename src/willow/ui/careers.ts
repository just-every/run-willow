import type { Bindings } from '../../auth.server'
import { employer } from '../employer'
import { careersOpening, careersOpenings } from '../hiring'
import { h, page } from './html'

const usd = new Intl.NumberFormat('en-US', {
 style: 'currency', currency: 'USD', maximumFractionDigits: 0,
})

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
 { publicBrand: { name: company?.name ?? 'Careers', href: '/careers' } })
}

export async function careersOpeningPage(env: Bindings, id: string) {
 const [company, job] = await Promise.all([employer(env), careersOpening(env, id)])
 const publicBrand = { name: company?.name ?? 'Careers', href: '/careers' }
 const back = h`<p class="back"><a href="/careers">← Open positions</a></p>`
 if (!company || !job) return page('Opening unavailable', null,
  h`${back}<h1>Opening unavailable</h1><p>This position is no longer accepting applications.</p>`, { status: 404, publicBrand })
 return page(job.name, null, h`${back}<h1>${job.name}</h1>
 <p>${job.location} · ${postingPay(job.payMin, job.payMax, job.payPeriod)}</p>
 <section class="card"><h2>About the role</h2>${job.description.split(/\n\s*\n/).map(paragraph => h`<p>${paragraph}</p>`)}</section>`,
 { publicBrand })
}
