import type { Bindings } from '../../auth.server'
import { normalizeEmail } from '../../modules/operator-auth/index.mjs'
import { requirePermission, type Actor } from '../actor'
import { commit, insist, now, one, stmt } from '../core'
import type { Input } from '../input'
import { activeGuard, authorityGuard, packetById, packetByToken, requireActive, type PacketRow } from './store'
import type { ContactField } from './types'

export type ContactStatus = 'awaiting' | 'submitted' | 'returned' | 'approved'
type Details = Partial<Record<ContactField, string>>

export function contactStep(packet: PacketRow) {
  return packet.contact_status === null ? null : {
    role: packet.contact_role!,
    workState: packet.work_state!,
    requiredFields: JSON.parse(packet.required_fields!) as ContactField[],
    status: packet.contact_status,
  }
}

export async function contactValues(env: Bindings, packet: PacketRow) {
  const row = await one<{ details: string | null; correction: string | null }>(env,
    'SELECT details, correction FROM wl_preboard_contacts WHERE packet_id = ? AND revision = ?', packet.id, packet.contact_revision)
  insist(row, 'stale', 409)
  return { details: JSON.parse(row.details ?? '{}') as Details, correction: row.correction }
}

function advancePacket(env: Bindings, packet: PacketRow) {
  return stmt(env, 'UPDATE wl_preboard_packets SET revision = revision + 1 WHERE id = ?', packet.id)
}

export async function submitContacts(env: Bindings, token: string, input: Input) {
  const packet = await packetByToken(env, token)
  const step = contactStep(packet)
  insist(step && step.status !== 'approved', 'packet_details_unavailable', 409)
  input.only(['step', ...step.requiredFields])
  const details: Details = {}
  for (const field of step.requiredFields) {
    const value = input.text(field, { max: field === 'personal_email' ? 254 : 400 })
    if (field === 'personal_email') {
      const email = normalizeEmail(value)
      insist(email, 'invalid_email')
      details[field] = email
    } else {
      details[field] = value
    }
  }
  await commit(env, [activeGuard(env, packet),
    stmt(env, `UPDATE wl_preboard_contacts
      SET status = 'submitted', revision = revision + 1, details = ?, correction = NULL, updated_at = ?
      WHERE packet_id = ?`, JSON.stringify(details), now(), packet.id),
    advancePacket(env, packet),
  ], { actor: `preboarding:${packet.id}`, action: 'preboarding.contacts.submit', subject: packet.id })
  return { status: 'submitted' as const }
}

function reviewAuthority(env: Bindings, actor: Actor) {
  return [authorityGuard(env, actor, 'people.manage'), authorityGuard(env, actor, 'people.private')]
}

export async function contactReview(env: Bindings, actor: Actor, id: string) {
  requirePermission(actor, 'people.manage', 'people.private')
  const packet = await packetById(env, id)
  requireActive(packet)
  const step = contactStep(packet)
  insist(step, 'packet_details_unavailable', 404)
  const values = await contactValues(env, packet)
  await commit(env, [...reviewAuthority(env, actor), activeGuard(env, packet)],
    { actor: actor.id, action: 'preboarding.contacts.read', subject: id })
  return { id, name: packet.name, ...step, revision: packet.contact_revision!, ...values }
}

export async function decideContacts(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'people.manage', 'people.private')
  input.only(['packet', 'revision', 'decision', 'correction', 'returnTo'])
  const packet = await packetById(env, input.text('packet', { max: 100 }))
  requireActive(packet)
  const revision = input.integer('revision', { min: 1, max: Number.MAX_SAFE_INTEGER })
  insist(packet.contact_status === 'submitted' && packet.contact_revision === revision, 'stale', 409)
  const decision = input.text('decision')
  insist(decision === 'approve' || decision === 'return', 'invalid_decision')
  const correction = decision === 'return' ? input.text('correction', { max: 400 }) : null
  const status = decision === 'approve' ? 'approved' : 'returned'
  await commit(env, [...reviewAuthority(env, actor), activeGuard(env, packet),
    stmt(env, `UPDATE wl_preboard_contacts SET status = ?, correction = ?, updated_at = ? WHERE packet_id = ?`,
    status, correction, now(), packet.id),
    advancePacket(env, packet),
  ], { actor: actor.id, action: `preboarding.contacts.${decision}`, subject: packet.id, detail: { revision } })
  return { id: packet.id, status }
}
