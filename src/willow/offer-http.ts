import type { Bindings } from '../auth.server'
import { auditRead, insist, WillowError } from './core'
import { serve } from './files'
import { Input } from './input'
import { candidateOffer, declineCandidateOffer, downloadOfferPayload, offerPayload, prepareCandidateSignature, signCandidateOffer } from './sign/offer-signatures'
import { CONSENT } from './sign/custody'
import { storedOfferFile } from './sign/offer-store'
import { describeError, h, hidden, page } from './ui/html'
import { offerConsent, signatureInputs } from './ui/hiring-offers'

const headers = { 'cache-control': 'no-store', 'referrer-policy': 'strict-origin', 'x-content-type-options': 'nosniff' }

export async function offerInvitationResponse(env: Bindings, request: Request, url: URL, token: string) {
 const wantsJson = request.headers.get('accept')?.includes('application/json') || request.headers.get('content-type')?.startsWith('application/json')
 const path = url.pathname
 const display = (title: string, body: ReturnType<typeof h>, status = 200) => {
  const response = page(title, null, body, { status, showNav: false, signing: true })
  response.headers.set('referrer-policy', 'strict-origin')
  return response
 }
 try {
  if (!['GET', 'HEAD', 'POST'].includes(request.method)) return new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD, POST' } })
  if (request.method === 'POST') insist(request.headers.get('origin') === env.AUTH_ORIGIN, 'invalid_origin', 403)
  const row = await candidateOffer(env, token)
  if (request.method === 'POST') {
   const input = await Input.from(request), action = input.text('action', { max: 12 })
   if (action === 'prepare') {
    const result = await prepareCandidateSignature(env, row, input)
    return wantsJson ? Response.json(result, { headers }) : new Response(null, { status: 303, headers: { ...headers, location: path + '?review=' + result.id } })
   }
   insist(action === 'sign' || action === 'decline', 'invalid_signature_action')
   const result = action === 'sign' ? await signCandidateOffer(env, row, input, request) : await declineCandidateOffer(env, row, input)
   if (wantsJson) return Response.json({ state: result.state }, { headers })
   return action === 'sign'
    ? display('Offer signed', h`<h1>Offer signed</h1><p>Your signature was recorded. HR will countersign and review the hire.</p>`)
    : display('Offer declined', h`<h1>Offer declined</h1><p>Your decision was recorded.</p>`)
  }
  const review = url.searchParams.get('review')
  if (url.searchParams.has('download')) {
   const response = review ? await downloadOfferPayload(env, row, null, review)
    : await serve(env, storedOfferFile(row, 'offer.pdf'), { download: true })
   if (!review) await auditRead(env, 'candidate', 'hiring.offer.download', row.application_id, { offer: row.id })
   response.headers.set('referrer-policy', 'strict-origin')
   return response
  }
  const payload = review ? await offerPayload(env, row, null, review) : null
  if (wantsJson) return Response.json({ title: row.title, revision: row.revision, expiresAt: row.expires_at,
   ...(payload ? { digest: payload.sha256, consent: CONSENT } : {}) }, { headers })
  const revision = hidden('revision', row.revision)
  return display(row.title, h`<h1>${row.title}</h1><section class="card">${payload
   ? h`<h2>Review and sign</h2><p><a href="${path}?review=${review}&amp;download=pdf">Download exact document to sign</a></p>
   <form method="post" action="${path}">${revision}${hidden('action', 'sign')}${hidden('payload', review)}${hidden('digest', payload.sha256)}
   ${offerConsent()}<button type="submit">Sign exact document</button></form>`
   : h`<h2>Review your offer</h2><p><a href="${path}?download=pdf">Download offer PDF</a></p>
   <form method="post" action="${path}">${revision}${hidden('action', 'prepare')}
   ${signatureInputs(JSON.parse(row.fields_json), 0)}<button type="submit">Review signature</button></form>`}</section>
   <section class="card"><form method="post" action="${path}">${revision}${hidden('action', 'decline')}
   <button class="secondary" type="submit">Decline offer</button></form></section>`)
 } catch (error) {
  if (!(error instanceof WillowError)) throw error
  if (wantsJson) return Response.json({ error: error.code }, { status: error.status, headers })
  if (error.status === 400 || error.status === 409)
   return display('Offer could not be saved', h`<h1>Offer could not be saved</h1><p>${describeError(error.code)}</p><p><a href="${path}">Return to offer</a></p>`, error.status)
  return display('Invitation unavailable', h`<h1>Invitation unavailable</h1><p>Ask the sender for a current invitation.</p>`, error.status)
 }
}
