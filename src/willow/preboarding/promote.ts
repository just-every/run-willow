import type { Bindings } from '../../auth.server'
import { requirePermission, type Actor } from '../actor'
import { guard, insist, now, stmt } from '../core'
import { activeGuard, authorityGuard, packetById, requireActive } from './store'
import { CONTACT_FIELDS } from './types'

/** Read validation is useful for preparation; the returned statements enforce it again. */
export async function validatePrepare(env: Bindings, actor: Actor, packetId: string) {
  requirePermission(actor, 'people.manage')
  const packet = await packetById(env, packetId)
  requireActive(packet)
  return { id: packet.id, name: packet.name, email: packet.email }
}

/** Append after person and period creation in the same joiner commit. */
export async function promotePacketStatements(env: Bindings, actor: Actor, packetId: string, personId: string,
  { rehire, suppliedPrivateFields }: { rehire: boolean; suppliedPrivateFields: boolean },
): Promise<D1PreparedStatement[]> {
  requirePermission(actor, 'people.manage')
  const packet = await packetById(env, packetId)
  requireActive(packet)
  const contacts = []
  if (packet.contact_status !== null) {
    insist(!rehire, 'preboarding_requires_new_person', 409)
    insist(packet.contact_status === 'approved', 'preboarding_details_need_approval', 409)
    insist(!suppliedPrivateFields, 'preboarding_details_already_approved', 409)
    // Copy the approved contact fields in SQL, keeping their values out of the joiner response.
    contacts.push(stmt(env, `UPDATE wl_person_private SET (${CONTACT_FIELDS.join(', ')}) = (
      SELECT ${CONTACT_FIELDS.map(field => `json_extract(details, '$.${field}')`).join(', ')}
      FROM wl_preboard_contacts WHERE packet_id = ? AND status = 'approved' AND revision = ?)
      WHERE person_id = ?`, packet.id, packet.contact_revision, personId))
  }
  return [authorityGuard(env, actor, 'people.manage'), activeGuard(env, packet),
    guard(env, 'stale', 'EXISTS (SELECT 1 FROM wl_periods WHERE person_id = ?) AND NOT EXISTS (SELECT 1 FROM wl_eeo_answers WHERE person_id = ?)', personId, personId),
    guard(env, 'stale', 'NOT EXISTS (SELECT 1 FROM wl_preboard_packets WHERE linked_person_id = ?)', personId),
    ...contacts,
    stmt(env, `INSERT INTO wl_eeo_answers (person_id, sequence, race_ethnicity, sex, recorded_at, recorded_on, recorded_by,
      form_version, hispanic, races, rule_version, veteran, veteran_classes, disability, contractor_forms,
      source, source_packet_id, source_sequence)
      SELECT ?, sequence, race_ethnicity, sex, recorded_at, recorded_on, NULL,
        form_version, hispanic, races, rule_version, veteran, veteran_classes, disability, contractor_forms,
        source, packet_id, sequence
      FROM wl_preboard_eeo_answers WHERE packet_id = ? ORDER BY sequence`, personId, packet.id),
    stmt(env, "UPDATE wl_preboard_packets SET status = 'linked', linked_person_id = ?, revision = revision + 1 WHERE id = ?", personId, packet.id),
    stmt(env, `INSERT INTO wl_audit (at, actor, action, subject, detail) VALUES (?, ?, 'preboarding.promote', ?, ?)`,
      now(), actor.id, packet.id, JSON.stringify({ person: personId })),
  ]
}
