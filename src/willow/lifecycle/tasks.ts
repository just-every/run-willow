// Task assignment is shared by the case, work queue, notices and write doors.
import type { Bindings } from '../../auth.server'
import { can, canAbout, type Actor, type Permission } from '../actor'
import { all, type Row } from '../core'
import { today } from '../dates'
import { currentTerms } from '../people'

export const ASSIGNEES = ['hr', 'manager', 'it', 'payroll', 'employee'] as const
export type Assignee = typeof ASSIGNEES[number]
export const ASSIGNEE_PERMISSION: Partial<Record<Assignee, Permission>> = { hr: 'people.manage', it: 'it.tasks', payroll: 'payroll.handoff' }

/** Only unfinished joiner work follows a manager change; completed evidence keeps its assignment. */
export async function taskAssignments(env: Bindings, tasks: Row[], date: string, caseRow?: Row): Promise<Row[]> {
  const follows = (task: Row) => task.assignee === 'manager' && task.status === 'open' && !task.superseded_at
    && (caseRow?.kind ?? task.kind) === 'joiner' && (caseRow?.status ?? task.case_status) === 'open'
  if (!tasks.some(follows)) return tasks
  const terms = await currentTerms(env, date)
  return tasks.map(task => follows(task) ? { ...task, assignee_person_id: terms.get(caseRow?.person_id ?? task.person_id)?.manager_person_id ?? null } : task)
}

/** The owner can take over manager work; employee work stays with the employee. */
export function answersFor(actor: Actor, task: Row, caseRow: Row): boolean {
  if (task.assignee === 'employee') return actor.personId === caseRow.person_id
  if (task.action === 'i9_section2') return actor.id === task.assigned_member_id && actor.personId !== caseRow.person_id && can(actor, 'people.manage')
  if (task.assignee === 'manager') return actor.owner || (task.assignee_person_id ? task.assignee_person_id === actor.personId : canAbout(actor, 'people.manage', caseRow.person_id))
  const permission = ASSIGNEE_PERMISSION[task.assignee as Assignee]!
  return permission === 'people.manage' ? canAbout(actor, permission, caseRow.person_id) : can(actor, permission)
}

/** Reopening I-9 work changes live completion times. Replay the business
 * events for a dated view without reading any signed form values. */
export async function i9CompletionsOn(env: Bindings, tasks: Row[], date: string, zone: string) {
  const cases = new Map<string, { completed: boolean; section1: boolean; section2: boolean }>()
  for (const task of tasks) if (task.action === 'i9_section2') {
    cases.set(task.case_id, { completed: false, section1: false, section2: false })
  }
  if (!cases.size) return cases
  const events = await all<{ subject: string; at: number; action: string; section: number; version: number }>(env,
    `SELECT subject,at,action,json_extract(detail,'$.section') AS section,json_extract(detail,'$.version') AS version
     FROM wl_audit WHERE action IN ('case.complete','i9.sign') AND subject IN (SELECT value FROM json_each(?)) ORDER BY seq`,
    JSON.stringify([...cases.keys()]))
  for (const event of events) {
    if (today(zone, event.at) > date) continue
    const state = cases.get(event.subject)!
    if (event.action === 'case.complete') state.completed = true
    else if (event.section === 2) state.section2 = true
    else {
      state.section1 = true
      if (event.version > 1) {
        state.completed = false
        state.section2 = false
      }
    }
  }
  return cases
}
