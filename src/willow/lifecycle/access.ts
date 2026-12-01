// A reviewed template's local action authorizes only this case's access teardown.
// Native status/version triggers invalidate credentials; the task and teardown
// share one batch so a refused completion cannot partially end access.
import type { Bindings } from '../../auth.server'
import { workflowAuthorityGuard } from '../ai-workflows-source'
import { actorFor, employerZone, requirePermission, type Actor } from '../actor'
import { all, commit, guard, insist, newId, now, one, stmt, WillowError, type Row } from '../core'
import { today } from '../dates'
import type { Input } from '../input'
import { blockedBy } from '../workflow-plan'
import { auditSequence, readReview, reviewGuards, saveReview } from '../workflow-review'
import { answersFor, taskAssignments } from './tasks'

export async function taskEndAccessStatements(env: Bindings, actor: Actor, task: Row, caseRow: Row): Promise<D1PreparedStatement[]> {
  insist(task.action === 'end_access' && task.status === 'open' && !task.superseded_at && caseRow.status === 'open', 'task_not_open', 409)
  insist(!task.access_cutoff_armed, 'cutoff_already_scheduled', 409)
  const snapshot = (await one(env, 'SELECT COALESCE(MAX(seq),0) AS seq FROM wl_audit'))!.seq
  const member = await one(env, `SELECT m.*,o.id AS operator_id,o.role,o.version FROM wl_members m
    LEFT JOIN wl_agent_people b ON b.member_id=m.id
    JOIN oa_operators o ON o.id=b.operator_id OR (b.operator_id IS NULL AND lower(o.email)=m.email) WHERE m.id=?`, actor.id)
  insist(member, 'forbidden', 403)
  const current = await actorFor(env, { id: member.id, email: member.email, name: member.name, owner: member.role === 'owner', personId: member.person_id, sessionId: actor.sessionId })
  const [assigned] = await taskAssignments(env, [task], current.today, caseRow)
  insist(answersFor(current, assigned, caseRow), 'not_your_task', 403)
  const statements = [
    guard(env, 'access_changed', '(SELECT COALESCE(MAX(seq),0) FROM wl_audit)=?', snapshot),
    guard(env, 'access_changed', `EXISTS(SELECT 1 FROM wl_members m LEFT JOIN wl_agent_people b ON b.member_id=m.id
      JOIN oa_operators o ON o.id=b.operator_id OR (b.operator_id IS NULL AND lower(o.email)=m.email)
      WHERE o.id=? AND m.id=? AND m.status='active' AND o.status='active' AND o.version=? AND o.role=?)`, member.operator_id, actor.id, member.version, member.role),
    guard(env, 'stale', "EXISTS(SELECT 1 FROM wl_case_tasks t JOIN wl_cases c ON c.id=t.case_id WHERE t.id=? AND t.action='end_access' AND t.status='open' AND t.superseded_at IS NULL AND t.access_cutoff_armed=0 AND c.id=? AND c.revision=? AND c.status='open')", task.id, caseRow.id, caseRow.revision),
  ]
  if (actor.sessionId) statements.push(guard(env, 'access_changed', "EXISTS(SELECT 1 FROM oa_sessions WHERE id=? AND operator_id=? AND operator_version=? AND revoked_at IS NULL AND expires_at>?)", actor.sessionId, member.operator_id, member.version, now()))
  return [...statements, ...await endPersonAccessStatements(env, caseRow.person_id, now())]
}

function accessTarget(env: Bindings, person: string) {
  return one(env, `SELECT m.id,m.status,o.id AS operator_id,o.role,o.version FROM wl_members m
    LEFT JOIN wl_agent_people b ON b.member_id=m.id
    LEFT JOIN oa_operators o ON o.id=b.operator_id OR (b.operator_id IS NULL AND lower(o.email)=m.email) WHERE m.person_id=?`, person)
}

async function endPersonAccessStatements(env: Bindings, person: string, instant: number) {
  const target = await accessTarget(env, person)
  if (!target) return [guard(env, 'stale', 'NOT EXISTS(SELECT 1 FROM wl_members WHERE person_id=?)', person)]
  insist(target.role !== 'owner', 'owner_access_fixed', 409)
  const statements = [guard(env, 'stale', `EXISTS(SELECT 1 FROM wl_members m LEFT JOIN wl_agent_people b ON b.member_id=m.id
    LEFT JOIN oa_operators o ON o.id=b.operator_id OR (b.operator_id IS NULL AND lower(o.email)=m.email)
    WHERE m.id=? AND m.person_id=? AND m.status=? AND o.id IS ?)`, target.id, person, target.status, target.operator_id)]
  if (target.operator_id) statements.push(
    guard(env, 'stale', "EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND version=? AND role<>'owner')", target.operator_id, target.version),
    // The native oa_operator_version trigger invalidates every outstanding link and credential.
    stmt(env, "UPDATE oa_operators SET status='inactive' WHERE id=?", target.operator_id),
    stmt(env, 'UPDATE oa_sessions SET revoked_at=COALESCE(revoked_at,?) WHERE operator_id=?', instant, target.operator_id),
  )
  else statements.push(guard(env, 'stale', 'NOT EXISTS(SELECT 1 FROM oa_operators o JOIN wl_members m ON lower(o.email)=m.email WHERE m.id=?)', target.id))
  statements.push(
    stmt(env, 'DELETE FROM wl_hiring_team WHERE member_id=?', target.id),
    stmt(env, 'DELETE FROM wl_member_levels WHERE member_id=?', target.id),
    stmt(env, 'DELETE FROM wl_permissions WHERE member_id=?', target.id),
    stmt(env, "UPDATE wl_members SET status='ended' WHERE id=?", target.id),
  )
  return statements
}

export const canScheduleCutoff = (task: Row, caseRow: Row) =>
  caseRow.kind === 'leaver' && caseRow.status === 'open' && task.action === 'end_access' &&
  task.status === 'open' && !task.superseded_at && !task.system && !task.evidence_required

// Interpret the reviewed clock time in the employer's zone. Verify both sides
// of a possible offset change so gaps and repeated times require another choice.
function cutoffInstant(date: string, clock: string, zone: string) {
  insist(/^([01]\d|2[0-3]):[0-5]\d$/.test(clock), 'invalid_cutoff_time')
  const local = Date.parse(`${date}T${clock}:00Z`)
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
  const offsets = new Set([local - 86_400_000, local + 86_400_000].map(instant =>
    offset.formatToParts(instant).find(part => part.type === 'timeZoneName')!.value.replace('GMT', '') || '+00:00'))
  const localClock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const matches = [...offsets].map(value => Date.parse(`${date}T${clock}:00${value}`))
    .filter(instant => Number.isFinite(instant) && today(zone, instant) === date && localClock.format(instant) === clock)
  insist(matches.length === 1, 'invalid_cutoff_time')
  return matches[0]
}

const departureMatches = `EXISTS(SELECT 1 FROM wl_periods p WHERE p.id=c.period_id AND p.person_id=c.person_id AND p.end_date=c.anchor_date)
  AND NOT EXISTS(SELECT 1 FROM wl_periods p WHERE p.person_id=c.person_id AND p.start_date>c.anchor_date AND p.start_date<=?)`

export async function cutoffMatchesDeparture(env: Bindings, caseId: string, date: string) {
  return !!await one(env, `SELECT 1 FROM wl_cases c WHERE c.id=? AND ${departureMatches}`, caseId, date)
}

async function accessTask(env: Bindings, id: string) {
  const task = await one(env, 'SELECT * FROM wl_case_tasks WHERE id=?', id)
  insist(task, 'task_not_found', 404)
  const caseRow = await one(env, 'SELECT * FROM wl_cases WHERE id=?', task.case_id)
  insist(caseRow && canScheduleCutoff(task, caseRow), 'cutoff_task_unavailable', 409)
  return { task, caseRow }
}

function cutoffRevisionGuard(env: Bindings, caseRow: Row) {
  return guard(env, 'stale', "EXISTS(SELECT 1 FROM wl_cases WHERE id=? AND revision=? AND status='open')", caseRow.id, caseRow.revision)
}

export async function previewAccessCutoff(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'people.manage')
  const sequence = await auditSequence(env)
  const { task, caseRow } = await accessTask(env, input.text('task', { max: 100 }))
  insist(!(await blockedBy(env, task)).length, 'dependencies_open', 409)
  const zone = await employerZone(env)
  const at = cutoffInstant(caseRow.anchor_date, input.text('time', { max: 5 }), zone)
  insist(at > now(), 'cutoff_in_past', 409)
  insist(await cutoffMatchesDeparture(env, caseRow.id, actor.today), 'cutoff_departure_changed', 409)
  insist((await accessTarget(env, caseRow.person_id))?.role !== 'owner', 'owner_access_fixed', 409)
  insist(!await one(env, "SELECT 1 FROM wl_case_tasks WHERE case_id=? AND id<>? AND status='open' AND superseded_at IS NULL AND access_cutoff_at IS NOT NULL", caseRow.id, task.id), 'cutoff_already_scheduled', 409)
  return saveReview(env, actor, 'access-cutoff', caseRow.id, caseRow.template_id, caseRow.anchor_date, sequence,
    { task: task.id, case: caseRow.id, person: caseRow.person_id, revision: caseRow.revision, at, zone })
}

export async function scheduleAccessCutoff(env: Bindings, actor: Actor, input: Input) {
  const review = await readReview(env, actor, input.text('review', { max: 100 }), 'access-cutoff')
  const { task, caseRow } = await accessTask(env, review.detail.task)
  const { at, zone } = review.detail
  insist(review.detail.revision === caseRow.revision, 'review_stale', 409)
  insist(at > now(), 'cutoff_in_past', 409)
  await commit(env, [
    workflowAuthorityGuard(env, actor),
    ...reviewGuards(env, actor, review),
    cutoffRevisionGuard(env, caseRow),
    stmt(env, 'UPDATE wl_case_tasks SET access_cutoff_at=?, access_cutoff_zone=?, access_cutoff_armed=1 WHERE id=?', at, zone, task.id),
    stmt(env, 'UPDATE wl_cases SET revision=? WHERE id=?', newId(), caseRow.id),
  ], { actor: actor.id, action: 'task.access.schedule', subject: task.id, detail: { case: caseRow.id, review: review.id, at, zone } })
  return { id: task.id, case: caseRow.id, accessCutoff: { at, zone } }
}

export async function cancelAccessCutoff(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'people.manage')
  const { task, caseRow } = await accessTask(env, input.text('task', { max: 100 }))
  insist(task.access_cutoff_at && task.access_cutoff_at === input.integer('at', { max: Number.MAX_SAFE_INTEGER }), 'stale', 409)
  await commit(env, [
    workflowAuthorityGuard(env, actor),
    cutoffRevisionGuard(env, caseRow),
    guard(env, 'stale', "EXISTS(SELECT 1 FROM wl_case_tasks WHERE id=? AND status='open' AND superseded_at IS NULL AND access_cutoff_at=?)", task.id, task.access_cutoff_at),
    stmt(env, 'UPDATE wl_case_tasks SET access_cutoff_at=NULL, access_cutoff_zone=NULL, access_cutoff_armed=0 WHERE id=?', task.id),
    stmt(env, 'UPDATE wl_cases SET revision=? WHERE id=?', newId(), caseRow.id),
  ], { actor: actor.id, action: 'task.access.cancel', subject: task.id, detail: { case: caseRow.id, at: task.access_cutoff_at, zone: task.access_cutoff_zone } })
  return { id: task.id, case: caseRow.id }
}

export async function runAccessCutoffs(env: Bindings, instant: number) {
  const date = today(await employerZone(env), Math.max(instant, now()))
  const due = await all(env, `SELECT t.*, c.person_id FROM wl_case_tasks t JOIN wl_cases c ON c.id=t.case_id
    WHERE t.status='open' AND t.superseded_at IS NULL AND t.access_cutoff_armed=1 AND t.access_cutoff_at<=? AND c.status='open' AND ${departureMatches}
    ORDER BY t.access_cutoff_at, t.id`, instant, date)
  for (const task of due) {
    try {
      await commit(env, [
        guard(env, 'stale', `EXISTS(SELECT 1 FROM wl_case_tasks t JOIN wl_cases c ON c.id=t.case_id
          WHERE t.id=? AND t.access_cutoff_armed=1 AND t.access_cutoff_at=? AND t.access_cutoff_zone=?
          AND t.action='end_access' AND t.status='open' AND t.superseded_at IS NULL
          AND t.system IS NULL AND t.evidence_required=0 AND c.kind='leaver' AND c.status='open'
          AND ${departureMatches})`, task.id, task.access_cutoff_at, task.access_cutoff_zone, date),
        guard(env, 'stale', "NOT EXISTS(SELECT 1 FROM wl_case_tasks d JOIN json_each(?) j ON d.id=j.value WHERE d.status<>'done' AND d.superseded_at IS NULL)", task.dependencies),
        ...await endPersonAccessStatements(env, task.person_id, instant),
        stmt(env, "UPDATE wl_case_tasks SET status='done', failure=NULL, completed_by='scheduler', completed_at=?, access_cutoff_armed=0 WHERE id=?", instant, task.id),
        stmt(env, 'UPDATE wl_cases SET revision=? WHERE id=?', newId(), task.case_id),
      ], { actor: 'scheduler', action: 'task.access.cutoff', subject: task.id, detail: { case: task.case_id, at: task.access_cutoff_at, zone: task.access_cutoff_zone } })
    } catch (error) {
      if (!(error instanceof WillowError) || !['stale', 'owner_access_fixed'].includes(error.code)) throw error
    }
  }
}
