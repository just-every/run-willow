// The audit receipt binds the draft and calculation to the reviewed business
// snapshot. It stores no person results and can be shared with the owner.
import type { Bindings } from '../../auth.server'
import { requireOwner, requirePermission, type Actor } from '../actor'
import { all, commit, guard, insist, json, newId, now, one, sha256Hex, stmt } from '../core'
import { addDays, daysBetween, requireDate } from '../dates'
import type { Input } from '../input'
import { liveLeaveActor } from '../leave-projection'
import { policyImpact } from './impact'

const REVIEW_ACTION = 'policy.impact.read'
const SOURCE = "SELECT COALESCE(MAX(seq),0) AS seq FROM wl_audit WHERE action NOT LIKE '%.read' AND action <> 'document.download'"
const sequence = async (env: Bindings) => (await one<{ seq: number }>(env, SOURCE))!.seq
const reviewFence = (env: Bindings, seq: number) => guard(env, 'policy_review_stale', `(${SOURCE}) = ?`, seq)
const draftFence = (env: Bindings, version: string) =>
  guard(env, 'already_approved', "EXISTS (SELECT 1 FROM wl_policy_versions WHERE id = ? AND status = 'draft')", version)
export const defaultImpactThrough = (from: string) => addDays(from, 365)

interface Receipt {
  version: string
  from: string
  through: string
  sequence: number
  digest: string
}

async function receiptFor(env: Bindings, id: string) {
  const row = await one<{ detail: string }>(env, 'SELECT detail FROM wl_audit WHERE action = ? AND subject = ?', REVIEW_ACTION, id)
  const receipt = json<Receipt | null>(row?.detail, null)
  insist(receipt, 'policy_review_not_found', 404)
  return receipt
}

export async function latestPolicyReviews(env: Bindings) {
  const rows = await all<{ version: string; id: string }>(env, `SELECT json_extract(a.detail, '$.version') AS version, a.subject AS id
    FROM wl_audit a JOIN wl_policy_versions v ON v.id = json_extract(a.detail, '$.version') AND v.status = 'draft'
    WHERE a.action = ? ORDER BY a.seq`, REVIEW_ACTION)
  return new Map(rows.map(row => [row.version, row.id]))
}

async function currentImpact(env: Bindings, receipt: Receipt) {
  insist(await sequence(env) === receipt.sequence, 'policy_review_stale', 409)
  const impact = await policyImpact(env, receipt.version, receipt.from, receipt.through)
  insist(impact && await sha256Hex(JSON.stringify(impact)) === receipt.digest
    && await sequence(env) === receipt.sequence, 'policy_review_stale', 409)
  return impact
}

export async function previewPolicy(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'leave.manage')
  const live = await liveLeaveActor(env, actor)
  requirePermission(live.actor, 'leave.manage')
  const version = input.text('version', { max: 100 })
  const from = requireDate(input.text('from', { optional: true, max: 10 }) || live.actor.today, 'invalid_policy_review_dates')
  const through = requireDate(input.text('through', { optional: true, max: 10 }) || defaultImpactThrough(from), 'invalid_policy_review_dates')
  insist(from >= live.actor.today && daysBetween(live.actor.today, from) <= 366
    && through >= from && daysBetween(from, through) <= 365,
    'invalid_policy_review_dates')
  const seq = await sequence(env)
  const draft = await one(env, 'SELECT status FROM wl_policy_versions WHERE id = ?', version)
  insist(draft, 'policy_not_found', 404)
  insist(draft.status === 'draft', 'already_approved', 409)
  const impact = await policyImpact(env, version, from, through)
  insist(impact, 'policy_review_stale', 409)
  const id = newId()
  const detail: Receipt = { version, from, through, sequence: seq, digest: await sha256Hex(JSON.stringify(impact)) }
  await commit(env, [reviewFence(env, seq), ...live.guards, draftFence(env, version)],
    { actor: live.actor.id, action: REVIEW_ACTION, subject: id, detail })
  return { id, ...impact }
}

export async function readPolicyReview(env: Bindings, actor: Actor, id: string) {
  requirePermission(actor, 'leave.manage')
  return { id, ...await currentImpact(env, await receiptFor(env, id)) }
}

export async function approvePolicy(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  const version = input.text('version', { max: 100 })
  const id = input.text('review', { optional: true, max: 100 })
  insist(id, 'policy_review_required', 409)
  const live = await liveLeaveActor(env, actor)
  requireOwner(live.actor)
  const receipt = await receiptFor(env, id)
  insist(receipt.version === version, 'policy_review_required', 409)
  const draft = await one(env, 'SELECT status FROM wl_policy_versions WHERE id = ?', version)
  insist(draft, 'policy_not_found', 404)
  insist(draft.status === 'draft', 'already_approved', 409)
  await currentImpact(env, receipt)
  await commit(env, [
    reviewFence(env, receipt.sequence), ...live.guards, draftFence(env, version),
    stmt(env, "UPDATE wl_policy_versions SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND status = 'draft'", live.actor.id, now(), version),
  ], { actor: live.actor.id, action: 'policy.approve', subject: version, detail: { review: id, from: receipt.from, through: receipt.through } })
  return { id: version, status: 'approved' }
}
