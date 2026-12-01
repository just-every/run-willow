// Read admission is not responsibility: proposal participants may see work they cannot decide.
import type { Actor } from './actor'
import type { WorkSource } from './work-sources'
import type { Row } from './core'

export const workAuthority = (source: WorkSource, actor: Actor) => source.approval || source.kind === 'change-request' ? source.responsible(actor) : source.visible(actor)

export function approvalAssignments(source: Pick<WorkSource, 'responsible' | 'preferred' | 'leaveBackup'>, members: Actor[], current?: Row) {
 const eligible = members.filter(source.leaveBackup?.regularResponsible ?? source.responsible)
 const owner = eligible.find(actor => actor.id === current?.owner) ?? eligible.find(actor => actor.id === source.preferred) ?? eligible[0]
 const substitute = eligible.find(actor => actor.id !== owner?.id && actor.id === current?.substitute) ?? eligible.find(actor => actor.id !== owner?.id)
 return { owner: owner?.id ?? null, substitute: substitute?.id ?? null }
}

/** A dated leave window changes the live duty without overwriting HR's work schedule. */
export function effectiveWorkSchedule(source: Pick<WorkSource, 'leaveBackup' | 'responsible'>, members: Actor[], schedule: Row) {
 const backup = source.leaveBackup
 if (!backup) return schedule
 const eligible = members.filter(actor => actor.id !== backup.owner && source.responsible(actor))
 const substitute = eligible.find(actor => actor.id === schedule.substitute) ?? eligible.find(actor => actor.id === schedule.owner) ?? eligible[0]
 return { ...schedule, owner: backup.owner, substitute: substitute?.id ?? null }
}

export const workRouteRevision = (source: WorkSource, revision: string) =>
 source.leaveBackup ? `${revision}:${source.leaveBackup.window}` : revision
