import type { Bindings } from '../auth.server'
import { insist, newId, WillowError } from './core'
import { CAREERS_DOORS, match } from './doors'
import { applyForOpening, careersOpening, careersOpenings } from './hiring'
import { Input } from './input'
import { careersListPage, careersOpeningPage } from './ui/careers'
import { h, page } from './ui/html'

const errors: Record<string, string> = {
 missing_name: 'Enter your full name.',
 too_long_name: 'Enter a name of no more than 200 characters.',
 missing_contactEmail: 'Enter a contact email address.',
 invalid_email: 'Enter a complete email address.',
 too_long_contactEmail: 'Enter an email address of no more than 254 characters.',
 submission_conflict: 'This form was already used. Open the job page again to start a new application.',
}
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }

export async function careersResponse(env: Bindings, request: Request, url: URL): Promise<Response | null> {
 const found = match(CAREERS_DOORS, url.pathname)
 if (!found) return null
 const detail = found.name === 'careersOpening'
 const allow = detail ? 'GET, HEAD, POST' : 'GET, HEAD'
 if (!allow.split(', ').includes(request.method)) return new Response(null, { status: 405, headers: { allow, ...headers } })
 const json = request.headers.get('accept')?.includes('application/json') || request.headers.get('content-type')?.startsWith('application/json')
 try {
  if (request.method === 'POST') {
   insist(request.headers.get('origin') === env.AUTH_ORIGIN, 'invalid_origin', 403)
   const result = await applyForOpening(env, found.id, await Input.from(request))
   if (json) return Response.json(result, { headers })
   return new Response(null, { status: 303, headers: { ...headers, location: '/careers?submitted=1' } })
  }
  if (detail) {
   const data = await careersOpening(env, found.id)
   const submission = newId()
   return json ? Response.json({ ...data, submission }, { headers }) : careersOpeningPage(data, submission)
  }
  const data = await careersOpenings(env)
  return json ? Response.json(data, { headers }) : careersListPage(data, url.searchParams.get('submitted') === '1')
 } catch (error) {
  if (!(error instanceof WillowError)) throw error
  const unavailable = ['not_found', 'opening_unavailable'].includes(error.code)
  const status = unavailable ? 404 : error.status
  if (json) return Response.json({ error: unavailable ? 'not_found' : error.code }, { status, headers })
  const title = unavailable ? 'Opening unavailable' : 'Application could not be submitted'
  const message = unavailable ? 'This opening is no longer available.' : errors[error.code] ?? 'Open the job page and try again.'
  return page(title, null, h`<h1>${title}</h1><p role="alert">${message}</p>
   ${detail && !unavailable ? h`<p><a href="${url.pathname}">Return to the application form</a></p>` : ''}
   <p><a href="/careers">See open positions</a></p>`, { status, brand: { name: 'Careers', href: '/careers' } })
 }
}
