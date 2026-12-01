import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { auditRead, commit, guard, insist, newId, now, one, sha256Hex, stmt, type Row } from '../core'
import { serve } from '../files'
import type { Input } from '../input'
import { proposalInsert } from '../proposals'
import { CONSENT, bytes } from './custody'
import { offerAvailable, offerBy, offerGuard, reviewerGuards, storedOfferFile } from './offer-store'
import { hrOffer } from './offers'
import { renderSignature } from './rendering'

const reviewMs = 15 * 60_000

export async function candidateOffer(env: Bindings, token: string) {
 insist(/^[a-f0-9]{64}$/.test(token), 'invitation_unavailable', 404)
 const row = await offerBy(env, 'token_hash', await sha256Hex(token))
 insist(row && await offerAvailable(env, row, 'invited'), 'invitation_unavailable', 404)
 return row
}

async function countersignerOffer(env: Bindings, actor: Actor, id: string) {
 const row = await hrOffer(env, actor, id)
 insist(row.hr_member === actor.id, 'signature_signer_required', 403)
 insist(await offerAvailable(env, row, 'accepted'), 'offer_changed', 409)
 return row
}

const bindingFor = (row: Row, actor: Actor | null) => actor ? sha256Hex(actor.sessionId) : Promise.resolve(row.token_hash as string)

async function payloadFor(env: Bindings, row: Row, binding: string, id: string) {
 const file = await one(env, 'SELECT * FROM wl_hiring_offer_files WHERE id=? AND offer_id=? AND offer_revision=? AND signer_binding=? AND created_at>?',
  id, row.id, row.revision, binding, now() - reviewMs)
 insist(file, 'offer_payload_expired', 409)
 return file
}

async function prepare(env: Bindings, row: Row, actor: Actor | null, input: Input) {
 input.only(['action', 'offer', 'revision', 'name', 'initial', 'text', 'returnTo'])
 insist(row.revision === input.integer('revision', { min: 1 }), 'offer_changed', 409)
 const signer = actor ? 1 : 0
 const { stored, values } = await renderSignature(env, { sha256: row.sha256, size: row.size }, JSON.parse(row.fields_json), signer, input)
 const binding = await bindingFor(row, actor), id = newId()
 await commit(env, [
  ...(actor ? reviewerGuards(env, actor, !!JSON.parse(row.snapshot).plan.payAmount) : []),
  offerGuard(env, row, actor ? 'accepted' : 'invited'),
  guard(env, 'offer_review_limit', '(SELECT COUNT(*) FROM wl_hiring_offer_files WHERE offer_id=? AND offer_revision=? AND created_at>?)<12', row.id, row.revision, now() - reviewMs),
  stmt(env, 'INSERT INTO wl_hiring_offer_files(id,offer_id,sha256,size,created_at,offer_revision,signer_binding,values_json) VALUES (?,?,?,?,?,?,?,?)',
   id, row.id, stored.sha256, stored.size, now(), row.revision, binding, JSON.stringify(values)),
 ], { actor: actor?.id ?? 'candidate', action: 'hiring.offer.prepare', subject: row.application_id, detail: { offer: row.id, signer, digest: stored.sha256 } })
 return { id, revision: row.revision, digest: stored.sha256 }
}

async function sign(env: Bindings, row: Row, actor: Actor | null, input: Input, request: Request) {
 input.only(['action', 'offer', 'revision', 'payload', 'digest', 'consent', 'returnTo'])
 insist(row.revision === input.integer('revision', { min: 1 }), 'offer_changed', 409)
 insist(input.flag('consent'), 'signature_consent_required')
 const binding = await bindingFor(row, actor)
 const file = await payloadFor(env, row, binding, input.text('payload', { max: 100 }))
 insist(input.text('digest', { max: 64 }) === file.sha256, 'signature_payload_changed', 409)
 await bytes(env, file.sha256, file.size)
 const at = now()
 const evidence = { signer: actor ? 'hr' : 'candidate', member: actor?.id ?? null,
  authentication: actor ? 'active-session' : 'application-invitation', at, language: 'en', consent: CONSENT,
  sourceDigest: row.sha256, payloadDigest: file.sha256, values: JSON.parse(file.values_json),
  ip: request.headers.get('cf-connecting-ip'), device: (request.headers.get('user-agent') ?? '').slice(0, 300) }
 const proposal = actor ? newId() : null
 const certificate = actor ? { offer: row.id, template: row.template_id, approvedDigest: row.approved_sha256,
  sha256: file.sha256, completedAt: at, signers: [JSON.parse(row.candidate_evidence), evidence] } : null
 await commit(env, [
  ...(actor ? reviewerGuards(env, actor, !!JSON.parse(row.snapshot).plan.payAmount) : []),
  offerGuard(env, row, actor ? 'accepted' : 'invited'),
  guard(env, 'offer_payload_expired', 'EXISTS(SELECT 1 FROM wl_hiring_offer_files WHERE id=? AND offer_id=? AND offer_revision=? AND signer_binding=? AND created_at>?)',
   file.id, row.id, row.revision, binding, now() - reviewMs),
  stmt(env, 'UPDATE wl_hiring_offer_files SET signer_binding=NULL WHERE offer_id=? AND offer_revision=?', row.id, row.revision),
  ...(actor ? [
   proposalInsert(env, actor, proposal!, 'joiner', 'Signed offer · ' + row.name, 'Willow Hiring', JSON.parse(row.snapshot)),
   stmt(env, "UPDATE wl_hiring_offers SET state='signed',revision=revision+1,current_file=?,proposal_id=?,certificate=? WHERE id=?",
    file.id, proposal, JSON.stringify(certificate), row.id),
  ] : [
   stmt(env, "UPDATE wl_hiring_offers SET state='accepted',revision=revision+1,current_file=?,candidate_evidence=?,token_hash=NULL WHERE id=?",
    file.id, JSON.stringify(evidence), row.id),
  ]),
 ], { actor: actor?.id ?? 'candidate', action: 'hiring.offer.sign', subject: row.application_id,
  detail: { offer: row.id, signer: evidence.signer, digest: file.sha256, proposal } })
 return { id: row.id, state: actor ? 'signed' : 'accepted', proposal }
}

export async function prepareCandidateSignature(env: Bindings, row: Row, input: Input) {
 return prepare(env, row, null, input)
}

export async function signCandidateOffer(env: Bindings, row: Row, input: Input, request: Request) {
 return sign(env, row, null, input, request)
}

export async function declineCandidateOffer(env: Bindings, row: Row, input: Input) {
 input.only(['action', 'revision'])
 insist(row.revision === input.integer('revision', { min: 1 }), 'offer_changed', 409)
 await commit(env, [offerGuard(env, row, 'invited'),
  stmt(env, "UPDATE wl_hiring_offers SET state='declined',revision=revision+1,token_hash=NULL WHERE id=?", row.id),
  stmt(env, 'UPDATE wl_hiring_offer_files SET signer_binding=NULL WHERE offer_id=? AND signer_binding IS NOT NULL', row.id),
 ], { actor: 'candidate', action: 'hiring.offer.decline', subject: row.application_id, detail: { offer: row.id } })
 return { state: 'declined' }
}

export async function prepareOfferCountersignature(env: Bindings, actor: Actor, input: Input) {
 return prepare(env, await countersignerOffer(env, actor, input.text('offer', { max: 100 })), actor, input)
}

export async function countersignOffer(env: Bindings, actor: Actor, input: Input, request: Request) {
 return sign(env, await countersignerOffer(env, actor, input.text('offer', { max: 100 })), actor, input, request)
}

export async function offerPayload(env: Bindings, row: Row, actor: Actor | null, id: string) {
 if (actor) await countersignerOffer(env, actor, row.id)
 return payloadFor(env, row, await bindingFor(row, actor), id)
}

export async function downloadOfferPayload(env: Bindings, row: Row, actor: Actor | null, id: string) {
 const file = await offerPayload(env, row, actor, id)
 await auditRead(env, actor?.id ?? 'candidate', 'hiring.offer.payload.download', row.application_id, { offer: row.id })
 return serve(env, storedOfferFile(file, 'offer-for-signature.pdf'), { download: true })
}
