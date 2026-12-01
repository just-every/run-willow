import type { Bindings } from '../../auth.server'
import { can, requirePermission, type Actor } from '../actor'
import { guard, insist, newId, now, one, stmt, type Row } from '../core'
import { bytes, session } from './custody'

const OFFER_PERMISSIONS = ['people.manage', 'people.private', 'documents.private'] as const
export const canReviewOffers = (actor: Actor) => OFFER_PERMISSIONS.every(permission => can(actor, permission))
export function requireOfferReviewer(actor: Actor, hasPay = false) {
 for (const permission of OFFER_PERMISSIONS) requirePermission(actor, permission)
 if (hasPay) requirePermission(actor, 'pay.read')
}

function currentAuthority(hasPay: boolean) {
 const permissions = hasPay ? [...OFFER_PERMISSIONS, 'pay.read'] : OFFER_PERMISSIONS
 return `EXISTS(SELECT 1 FROM wl_members m LEFT JOIN wl_agent_people b ON b.member_id=m.id
 JOIN oa_operators o ON o.id=b.operator_id OR (b.operator_id IS NULL AND lower(o.email)=m.email)
 WHERE m.id=? AND m.status='active' AND o.status='active' AND
 (o.role='owner' OR (${permissions.map(p => `EXISTS(SELECT 1 FROM wl_effective_permissions WHERE member_id=m.id AND permission='${p}')`).join(' AND ')})))`
}

export const reviewerGuards = (env: Bindings, actor: Actor, hasPay: boolean) => [
 session(env, actor),
 guard(env, 'offer_authority_changed', currentAuthority(hasPay), actor.id),
]

export const OPEN_APPLICATION = `EXISTS(SELECT 1 FROM wl_hiring_applications a
 WHERE a.id=? AND a.revision=? AND lower(trim(a.stage))='offer'
 AND NOT EXISTS(SELECT 1 FROM wl_hiring_closures c WHERE c.application_id=a.id))`

export const blockingOffer = `EXISTS(SELECT 1 FROM wl_hiring_offers o LEFT JOIN wl_proposals p ON p.id=o.proposal_id
 WHERE o.application_id=? AND o.id<>? AND
 ((o.state IN ('draft','invited','accepted') AND o.application_revision=? AND o.expires_at>?)
 OR (o.state='signed' AND p.status IN ('pending','approved'))))`

// A pinned template may be revised after issue. Its current folder audience
// must still permit sharing with the candidate's reviewed terms.
export const SHAREABLE_SOURCE = `EXISTS(SELECT 1 FROM wl_company_file_versions v JOIN wl_company_files f ON f.id=v.file_id
 JOIN wl_company_folder_versions folder ON folder.folder_id=f.folder_id
 WHERE v.id=? AND folder.version=(SELECT MAX(version) FROM wl_company_folder_versions WHERE folder_id=f.folder_id)
 AND folder.retired=0 AND (folder.audience_kind='everyone'
 OR (folder.audience_kind='department' AND folder.audience_id=?)
 OR (folder.audience_kind='location' AND folder.audience_id=?)))`

export const RESTRICTED_CATEGORY = 'EXISTS(SELECT 1 FROM wl_doc_categories WHERE id=? AND manager_reads=0)'

export function offerBy(env: Bindings, key: 'id' | 'token_hash' | 'proposal_id', value: string) {
 return one(env, `SELECT o.*,t.title,t.category_id,t.source_version,t.fields_json,
 f.sha256,f.size,a.name,a.contact_email
 FROM wl_hiring_offers o JOIN wl_sign_templates t ON t.id=o.template_id
 JOIN wl_hiring_applications a ON a.id=o.application_id
 JOIN wl_hiring_offer_files f ON f.id=o.current_file AND f.offer_id=o.id WHERE o.${key}=?`, value)
}

function eligibility(row: Row, state: string) {
 const { plan, currency } = JSON.parse(row.snapshot)
 return {
  condition: `${OPEN_APPLICATION} AND ${SHAREABLE_SOURCE} AND ${RESTRICTED_CATEGORY} AND ${currentAuthority(!!plan.payAmount)}
   AND EXISTS(SELECT 1 FROM wl_employer WHERE currency=?)
   AND EXISTS(SELECT 1 FROM wl_hiring_offers WHERE id=? AND revision=? AND state=? AND expires_at>?)`,
  params: [row.application_id, row.application_revision, row.source_version, plan.departmentId, plan.locationId,
   row.category_id, row.hr_member, currency, row.id, row.revision, state, now()],
 }
}

export async function offerAvailable(env: Bindings, row: Row, state: string) {
 const { condition, params } = eligibility(row, state)
 return !!await one(env, 'SELECT 1 WHERE ' + condition, ...params)
}

export function offerGuard(env: Bindings, row: Row, state: string) {
 const { condition, params } = eligibility(row, state)
 return guard(env, 'offer_changed', condition, ...params)
}

export function storedOfferFile(row: Row, filename: string) {
 return { filename, mediaType: 'application/pdf', sha256: String(row.sha256), size: Number(row.size) }
}

/** Filing is an extension of the reviewed joiner transaction. */
export async function fileOfferOnHire(env: Bindings, actor: Actor, proposalId: string, personId: string) {
 if (!await one(env, 'SELECT 1 FROM wl_hiring_offers WHERE proposal_id=?', proposalId)) return null
 const offer = await offerBy(env, 'proposal_id', proposalId)
 insist(offer, 'offer_changed', 409)
 const { plan, currency } = JSON.parse(offer.snapshot)
 requireOfferReviewer(actor, !!plan.payAmount)
 insist(offer.state === 'signed' && !offer.filed_version && JSON.parse(offer.certificate).sha256 === offer.sha256, 'offer_changed', 409)
 await bytes(env, offer.sha256, offer.size)
 const document = newId(), version = newId(), at = now()
 return {
  version, sha256: String(offer.sha256),
  statements: [
   ...reviewerGuards(env, actor, !!plan.payAmount),
   guard(env, 'offer_changed', `${OPEN_APPLICATION} AND ${RESTRICTED_CATEGORY} AND EXISTS(SELECT 1 FROM wl_employer WHERE currency=?)
    AND EXISTS(SELECT 1 FROM wl_hiring_offers WHERE id=? AND proposal_id=? AND state='signed' AND filed_version IS NULL)`,
   offer.application_id, offer.application_revision, offer.category_id, currency, offer.id, proposalId),
   stmt(env, 'INSERT INTO wl_documents(id,person_id,category_id,title,revision,created_by,created_at) VALUES(?,?,?,?,?,?,?)',
    document, personId, offer.category_id, offer.title, newId(), actor.id, at),
   stmt(env, 'INSERT INTO wl_document_versions(id,document_id,number,filename,media_type,size,sha256,uploaded_by,uploaded_at) VALUES(?,?,1,?,?,?,?,?,?)',
    version, document, 'signed-offer.pdf', 'application/pdf', offer.size, offer.sha256, actor.id, at),
   stmt(env, "INSERT INTO wl_hiring_closures(application_id,outcome,closed_at,closed_by) VALUES (?,'hired',?,?)", offer.application_id, at, actor.id),
   stmt(env, 'UPDATE wl_hiring_applications SET revision=revision+1 WHERE id=?', offer.application_id),
   stmt(env, "UPDATE wl_applicant_eeo_invitations SET revoked_at=?,revoked_by=? WHERE application_id=? AND revoked_at IS NULL AND phase='pre-offer'", at, actor.id, offer.application_id),
   stmt(env, 'UPDATE wl_hiring_offers SET filed_person=?,filed_version=? WHERE id=?', personId, version, offer.id),
  ],
 }
}
