import type { Bindings } from '../../auth.server'
import { requirePermission, type Actor } from '../actor'
import { all, commit, insist, newId, one, stmt } from '../core'
import type { Input } from '../input'
import { authorityGuard } from './store'

export const CONTACT_FIELDS = ['personal_email', 'phone', 'address', 'emergency_contact'] as const
export type ContactField = typeof CONTACT_FIELDS[number]

export interface PacketType {
  id: string
  role: string
  workState: string
  requiredFields: ContactField[]
}

interface TypeRow { id: string; role: string; work_state: string; required_fields: string }

function project(row: TypeRow): PacketType {
  return { id: row.id, role: row.role, workState: row.work_state, requiredFields: JSON.parse(row.required_fields) }
}

export async function packetTypes(env: Bindings, actor: Actor) {
  requirePermission(actor, 'people.manage')
  return (await all<TypeRow>(env, 'SELECT * FROM wl_preboard_packet_types ORDER BY role, work_state')).map(project)
}

export async function packetType(env: Bindings, id: string) {
  const row = await one<TypeRow>(env, 'SELECT * FROM wl_preboard_packet_types WHERE id = ?', id)
  insist(row, 'packet_type_not_found', 404)
  return project(row)
}

export async function savePacketType(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'people.manage')
  input.only(['role', 'workState', 'requiredFields', 'returnTo'])
  const role = input.text('role', { max: 120 })
  const workState = input.text('workState', { max: 2 }).toUpperCase()
  insist(/^[A-Z]{2}$/.test(workState), 'invalid_workState')
  const fields = input.list('requiredFields')
  const requiredFields = CONTACT_FIELDS.filter(field => fields.includes(field))
  insist(requiredFields.length && requiredFields.length === fields.length, 'invalid_requiredFields')
  await commit(env, [authorityGuard(env, actor, 'people.manage'),
    stmt(env, `INSERT INTO wl_preboard_packet_types (id, role, work_state, required_fields) VALUES (?, ?, ?, ?)
      ON CONFLICT (role, work_state) DO UPDATE SET role = excluded.role, required_fields = excluded.required_fields`,
    newId(), role, workState, JSON.stringify(requiredFields)),
  ], { actor: actor.id, action: 'preboarding.packetType', subject: 'preboarding' })
  const row = (await one<{ id: string }>(env, 'SELECT id FROM wl_preboard_packet_types WHERE role = ? AND work_state = ?', role, workState))!
  return { id: row.id }
}
