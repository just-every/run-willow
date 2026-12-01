import type { Bindings } from '../../auth.server'
import { createD1DevelopmentOutbox } from '../../modules/mail/src/development/index.mjs'
import { mailOff, operatorMail } from '../../mail.server.mjs'
import { can, type Actor } from '../actor'
import { all, auditRead, commit, guard, insist, newId, now, one, sha256Hex, stmt, type Row } from '../core'
import { serve } from '../files'
import { candidateForOffer } from '../hiring'
import type { Input } from '../input'
import { prepareProposal } from '../proposals'
import { requireEmployer } from '../employer'
import { bytes } from './custody'
import { renderFields } from './rendering'
import { signatureTemplates } from './templates'
import { OPEN_APPLICATION, RESTRICTED_CATEGORY, SHAREABLE_SOURCE, blockingOffer, canReviewOffers, offerAvailable, offerBy, offerGuard, requireOfferReviewer, reviewerGuards, storedOfferFile } from './offer-store'

const dayMs = 86_400_000
const draftMs = 30 * 60_000
const planFields = ['phone', 'address', 'workEmail', 'jobTitle', 'startDate', 'employmentType', 'departmentId', 'locationId', 'managerPersonId', 'scheduleId', 'payBasis', 'payAmount'] as const
const signingFields = ['signature', 'initial', 'date', 'text']
type Template = Awaited<ReturnType<typeof signatureTemplates>>[number]

function offerTemplate(template: Template) {
 return template.current && template.approvedAt && template.signers.join(',') === 'employee,hr'
  && ['employee_name', 'job_title', 'start_date'].every(kind => template.fields.some((f: Row) => f.kind === kind))
}

export async function offerTemplates(env: Bindings, actor: Actor) {
 const categories = new Set((await all(env, 'SELECT id FROM wl_doc_categories WHERE manager_reads=0')).map(row => row.id))
 return (await signatureTemplates(env, actor)).filter(t => offerTemplate(t) && categories.has(t.category))
}

async function currentTemplate(env: Bindings, actor: Actor, id: string) {
 const template = (await offerTemplates(env, actor)).find(t => t.id === id)
 insist(template, 'offer_template_required', 409)
 return template
}

function templateGuard(env: Bindings, template: Template) {
 return guard(env, 'signature_template_changed', `NOT EXISTS(SELECT 1 FROM wl_sign_templates WHERE family=? AND version>?)
 AND EXISTS(SELECT 1 FROM wl_company_file_versions v WHERE v.id=? AND v.sha256=?
 AND v.version=(SELECT MAX(version) FROM wl_company_file_versions WHERE file_id=v.file_id))`,
 template.family, template.version, template.sourceVersion, template.sourceSha256)
}

export async function reviewOffer(env: Bindings, actor: Actor, input: Input) {
 requireOfferReviewer(actor)
 input.only(['application', 'revision', 'signatureTemplate', 'joinerTemplate', ...planFields, 'returnTo'])
 const { row, opening } = await candidateForOffer(env, actor, input.text('application', { max: 100 }))
 insist(row.revision === input.integer('revision', { min: 1 }) && row.stage.trim().toLowerCase() === 'offer', 'offer_stage_required', 409)
 insist(await one(env, 'SELECT 1 WHERE ' + OPEN_APPLICATION, row.id, row.revision), 'offer_changed', 409)
 const id = newId()
 insist(!await one(env, 'SELECT 1 WHERE ' + blockingOffer, row.id, id, row.revision, now()), 'offer_already_open', 409)
 insist(row.contact_email !== actor.email, 'signature_distinct_signers_required', 409)
 const template = await currentTemplate(env, actor, input.text('signatureTemplate', { max: 100 }))
 const plan: Record<string, string | null> = Object.fromEntries(planFields.map(key => [key, input.text(key, { optional: true, max: 400 }) || null]))
 Object.assign(plan, { legalName: row.name, personal_email: row.contact_email, jobTitle: plan.jobTitle ?? opening.name, template: input.text('joinerTemplate', { max: 100 }) })
 insist(!plan.payBasis || plan.payAmount, 'missing_payAmount')
 requireOfferReviewer(actor, !!plan.payAmount)
 const proposal = await prepareProposal(env, actor, 'joiner', plan)
 const label = async (table: string, id: string | null) => id ? (await one(env, `SELECT name FROM ${table} WHERE id=?`, id))?.name as string : ''
 const currency = (await requireEmployer(env)).currency
 const values: Record<string, string> = {
  employee_name: row.name, job_title: plan.jobTitle!, start_date: plan.startDate!, work_email: plan.workEmail ?? '',
  manager_name: plan.managerPersonId ? (await one(env, "SELECT COALESCE(NULLIF(preferred_name,''),legal_name) AS name FROM wl_people WHERE id=?", plan.managerPersonId))?.name : '',
  location: await label('wl_locations', plan.locationId), department: await label('wl_departments', plan.departmentId),
  compensation: plan.payAmount ? `${currency} ${Number(plan.payAmount).toFixed(2)} ${plan.payBasis}` : '',
 }
 const fields = template.fields.filter((f: Row) => !signingFields.includes(f.kind))
 insist(fields.every((f: Row) => values[f.kind]), 'offer_template_merge_missing', 409)
 insist(['compensation', 'manager_name', 'location'].every(kind => !values[kind] || fields.some((f: Row) => f.kind === kind)), 'offer_template_terms_missing', 409)
 insist(await one(env, 'SELECT 1 WHERE ' + SHAREABLE_SOURCE, template.sourceVersion, plan.departmentId, plan.locationId), 'signature_source_target_denied', 403)
 const source = await one(env, 'SELECT sha256,size FROM wl_company_file_versions WHERE id=?', template.sourceVersion)
 insist(source, 'signature_source_missing', 409)
 const pdf = await renderFields(env, { sha256: source.sha256, size: source.size }, template.fields, values, 'offer.pdf')
 const file = newId(), at = now()
 await commit(env, [
  ...reviewerGuards(env, actor, !!plan.payAmount),
  templateGuard(env, template),
  guard(env, 'offer_changed', OPEN_APPLICATION, row.id, row.revision),
  guard(env, 'offer_already_open', 'NOT ' + blockingOffer, row.id, id, row.revision, at),
  guard(env, 'signature_category_denied', RESTRICTED_CATEGORY, template.category),
  guard(env, 'signature_source_target_denied', SHAREABLE_SOURCE, template.sourceVersion, plan.departmentId, plan.locationId),
  stmt(env, `INSERT INTO wl_hiring_offers(id,application_id,application_revision,template_id,hr_member,snapshot,approved_sha256,current_file,state,created_at,expires_at)
   VALUES(?,?,?,?,?,?,?,?,'draft',?,?)`, id, row.id, row.revision, template.id, actor.id, JSON.stringify({ ...proposal, currency }), pdf.sha256, file, at, at + draftMs),
  stmt(env, 'INSERT INTO wl_hiring_offer_files(id,offer_id,sha256,size,created_at) VALUES (?,?,?,?,?)', file, id, pdf.sha256, pdf.size, at),
 ], { actor: actor.id, action: 'hiring.offer.review', subject: row.id, detail: { offer: id, digest: pdf.sha256 } })
 return { id, digest: pdf.sha256 }
}

function randomInvitation() {
 return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function deliverOffer(env: Bindings, row: Row, token: string) {
 if (mailOff(env)) return 'refused'
 if (!env.MAIL_FROM) return 'failed'
 const link = new URL('/offer-signing/' + token, env.AUTH_ORIGIN).href
 const message = { deliveryId: row.id, from: env.MAIL_FROM, to: [String(row.contact_email)], subject: 'Willow: review your employment offer',
  text: `Please review your employment offer in Willow.\n\nOpen your private invitation: ${link}\n`,
  html: `<p>Please review your employment offer in Willow.</p><p><a href="${link.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">Open your private invitation</a></p>`,
  headers: { 'Auto-Submitted': 'auto-generated' } }
 try {
  if (env.AUTH_LOCAL === 'true') {
   await createD1DevelopmentOutbox({ db: env.DB }).put(message)
   return 'development'
  }
  const result = await operatorMail(env)?.send(message)
  if (result?.status === 'accepted' || result?.status === 'uncertain') return result.status
  return result ? 'refused' : 'failed'
 } catch { return 'failed' }
}

export async function hrOffer(env: Bindings, actor: Actor, id: string) {
 requireOfferReviewer(actor)
 const row = await offerBy(env, 'id', id)
 insist(row, 'not_found', 404)
 requireOfferReviewer(actor, !!JSON.parse(row.snapshot).plan.payAmount)
 return row
}

export async function sendOffer(env: Bindings, actor: Actor, input: Input) {
 input.only(['offer', 'digest', 'approved', 'expiryDays', 'returnTo'])
 const row = await hrOffer(env, actor, input.text('offer', { max: 100 }))
 insist(actor.id === row.hr_member && input.flag('approved') && input.text('digest', { max: 64 }) === row.approved_sha256, 'offer_review_required', 409)
 insist(await offerAvailable(env, row, 'draft'), 'offer_changed', 409)
 const template = await currentTemplate(env, actor, row.template_id)
 const { plan, currency } = JSON.parse(row.snapshot)
 insist(JSON.stringify({ ...await prepareProposal(env, actor, 'joiner', plan), currency }) === row.snapshot, 'offer_changed', 409)
 await bytes(env, row.sha256, row.size)
 const expiryDays = input.integer('expiryDays', { min: 1, max: 30, optional: true }) ?? 14
 const token = randomInvitation()
 await commit(env, [
  ...reviewerGuards(env, actor, !!plan.payAmount), templateGuard(env, template), offerGuard(env, row, 'draft'),
  stmt(env, "UPDATE wl_hiring_offers SET state='invited',revision=revision+1,token_hash=?,expires_at=? WHERE id=?",
   await sha256Hex(token), now() + expiryDays * dayMs, row.id),
 ], { actor: actor.id, action: 'hiring.offer.send', subject: row.application_id, detail: { offer: row.id } })
 const delivery = await deliverOffer(env, row, token)
 await commit(env, [stmt(env, 'UPDATE wl_hiring_offers SET delivery=? WHERE id=?', delivery, row.id)],
  { actor: actor.id, action: 'hiring.offer.delivery', subject: row.application_id, detail: { offer: row.id, delivery } }).catch(() => {})
 return { id: row.id, delivery, notice: ['accepted', 'development'].includes(delivery)
  ? 'Offer approved. Check invitation delivery below.' : 'Offer approved. Check delivery before issuing a new invitation.' }
}

export async function withdrawOffer(env: Bindings, actor: Actor, input: Input) {
 input.only(['offer', 'revision', 'returnTo'])
 const row = await hrOffer(env, actor, input.text('offer', { max: 100 }))
 const revision = input.integer('revision', { min: 1 })
 insist(['draft', 'invited', 'accepted'].includes(row.state) && row.revision === revision, 'offer_changed', 409)
 await commit(env, [
  ...reviewerGuards(env, actor, !!JSON.parse(row.snapshot).plan.payAmount),
  guard(env, 'offer_changed', "EXISTS(SELECT 1 FROM wl_hiring_offers WHERE id=? AND revision=? AND state IN ('draft','invited','accepted'))", row.id, revision),
  stmt(env, "UPDATE wl_hiring_offers SET state='withdrawn',revision=revision+1,token_hash=NULL WHERE id=?", row.id),
  stmt(env, 'UPDATE wl_hiring_offer_files SET signer_binding=NULL WHERE offer_id=? AND signer_binding IS NOT NULL', row.id),
 ], { actor: actor.id, action: 'hiring.offer.withdraw', subject: row.application_id, detail: { offer: row.id } })
 return { id: row.id }
}

export async function applicationOffers(env: Bindings, actor: Actor, application: string) {
 if (!canReviewOffers(actor)) return []
 const { row: candidate } = await candidateForOffer(env, actor, application)
 const rows = await all(env, `SELECT o.id, o.state, o.expires_at, o.delivery, o.application_revision, o.proposal_id, o.filed_version,
 json_extract(o.snapshot,'$.plan.payAmount') AS pay, t.title, p.status AS proposal_status
 FROM wl_hiring_offers o JOIN wl_sign_templates t ON t.id=o.template_id LEFT JOIN wl_proposals p ON p.id=o.proposal_id
 WHERE o.application_id=? ORDER BY o.created_at DESC,o.id`, application)
 return rows.map(row => ({ id: row.id, title: row.pay && !can(actor, 'pay.read') ? 'Restricted offer' : row.title,
  canOpen: !row.pay || can(actor, 'pay.read'), state: offerState(row, candidate.revision), delivery: row.delivery, proposal: row.proposal_status ? row.proposal_id : null, version: row.filed_version,
  proposalStatus: row.proposal_status }))
}

export function offerState(row: Row, applicationRevision = row.application_revision) {
 if (!['draft', 'invited', 'accepted'].includes(row.state)) return row.state
 if (row.application_revision !== applicationRevision) return 'withdrawn'
 return row.expires_at <= now() ? 'expired' : row.state
}

export async function offerDownload(env: Bindings, actor: Actor, row: Row, certificate: boolean) {
 if (certificate) {
  insist(row.state === 'signed' && row.certificate, 'not_found', 404)
  await auditRead(env, actor.id, 'hiring.offer.certificate.download', row.application_id, { offer: row.id })
  return new Response(row.certificate, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store',
   'content-disposition': 'attachment; filename="offer-certificate.json"', 'x-content-type-options': 'nosniff' } })
 }
 await auditRead(env, actor.id, 'hiring.offer.download', row.application_id, { offer: row.id })
 return serve(env, storedOfferFile(row, row.state === 'signed' ? 'signed-offer.pdf' : 'offer.pdf'), { download: true })
}
