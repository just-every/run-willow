import type { Bindings } from '../auth.server'
import { employerZone, MEMBER_OPERATOR, requirePermission, type Actor } from './actor'
import { all, commit, guard, insist, newId, now, one, stmt, type Row } from './core'
import { requireDate, today } from './dates'
import type { Input } from './input'
import { liveLeaveActor } from './leave-projection'

const ACTIVE_MEMBERS = `FROM wl_members m ${MEMBER_OPERATOR}
  WHERE m.status='active' AND o.status='active'`

export async function leaveBackups(env: Bindings, actor: Actor) {
  requirePermission(actor, 'leave.manage')
  const [members, windows] = await Promise.all([
    all<{ id: string; name: string }>(env, `SELECT m.id,m.name ${ACTIVE_MEMBERS} ORDER BY m.name,m.id`),
    all<{ id: string; approver: string; backup: string; startDate: string; endDate: string; approverName: string; backupName: string }>(env, `
      SELECT d.id,d.approver_member_id AS approver,d.backup_member_id AS backup,d.start_date AS startDate,d.end_date AS endDate,
             p.name AS approverName,b.name AS backupName
      FROM wl_leave_backups d JOIN wl_members p ON p.id=d.approver_member_id JOIN wl_members b ON b.id=d.backup_member_id
      WHERE d.revoked_at IS NULL AND d.end_date>=? ORDER BY d.start_date,p.name,d.id`, actor.today),
  ])
  return { members, windows }
}

export async function setLeaveBackup(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'leave.manage')
  const live = await liveLeaveActor(env, actor)
  requirePermission(live.actor, 'leave.manage')
  const approver = input.text('approver', { max: 100 }), backup = input.text('backup', { max: 100 })
  const start = requireDate(input.text('startDate', { max: 10 }), 'invalid_dates')
  const end = requireDate(input.text('endDate', { max: 10 }), 'invalid_dates')
  insist(end >= start && end >= live.actor.today, 'invalid_dates')
  insist(approver !== backup, 'same_leave_approver')
  const admitted = `(SELECT COUNT(*) ${ACTIVE_MEMBERS} AND m.id IN (?,?))=2`
  const available = `NOT EXISTS(SELECT 1 FROM wl_leave_backups
    WHERE approver_member_id=? AND revoked_at IS NULL AND start_date<=? AND end_date>=?)`
  const [members, window] = await Promise.all([
    one<{ ok: number }>(env, `SELECT ${admitted} AS ok`, approver, backup),
    one<{ ok: number }>(env, `SELECT ${available} AS ok`, approver, end, start),
  ])
  insist(members?.ok, 'leave_backup_member_unavailable', 409)
  insist(window?.ok, 'leave_backup_overlap', 409)
  const id = newId()
  await commit(env, [
    ...live.guards,
    guard(env, 'stale', admitted, approver, backup),
    guard(env, 'stale', available, approver, end, start),
    stmt(env, 'INSERT INTO wl_leave_backups(id,approver_member_id,backup_member_id,start_date,end_date,created_at) VALUES(?,?,?,?,?,?)', id, approver, backup, start, end, now()),
  ], { actor: live.actor.id, action: 'leave.backup.set', subject: id, detail: { approver, backup, startDate: start, endDate: end } })
  return { id }
}

export async function revokeLeaveBackup(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'leave.manage')
  const live = await liveLeaveActor(env, actor)
  requirePermission(live.actor, 'leave.manage')
  const id = input.text('backupWindow', { max: 100 })
  await commit(env, [
    ...live.guards,
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_leave_backups WHERE id=? AND revoked_at IS NULL)', id),
    stmt(env, 'UPDATE wl_leave_backups SET revoked_at=? WHERE id=?', now(), id),
  ], { actor: live.actor.id, action: 'leave.backup.revoke', subject: id })
  return { id }
}

export async function activeLeaveBackups(env: Bindings, date: string) {
  const rows = await all<{ id: string; approver: string; backup: string; person: string | null }>(env, `
    WITH active AS (SELECT m.id,m.person_id ${ACTIVE_MEMBERS})
    SELECT d.id,d.approver_member_id AS approver,m.id AS backup,m.person_id AS person
    FROM wl_leave_backups d JOIN active m ON m.id=d.backup_member_id
    WHERE d.revoked_at IS NULL AND d.start_date<=? AND d.end_date>=?`, date, date)
  return new Map(rows.map(row => [row.approver, row]))
}

/** A dated assignment only substitutes the original route, for pending decisions. */
export function leaveBackupFor(request: Row, backups: Awaited<ReturnType<typeof activeLeaveBackups>>) {
  const backup = request.status === 'pending' ? backups.get(request.approver_member_id) : undefined
  return backup && backup.backup !== request.requested_by && backup.person !== request.person_id
    ? backup : undefined
}

export const routedLeaveApprover = (request: Row, backups: Awaited<ReturnType<typeof activeLeaveBackups>>): string | null =>
  leaveBackupFor(request, backups)?.backup ?? request.approver_member_id

/** The audited write checks that the employer-local date used to resolve the route still holds. */
export async function leaveRoutingDateFence(env: Bindings, date: string) {
  const zone = await employerZone(env)
  const instant = now()
  insist(today(zone, instant) === date, 'access_changed', 409)
  const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
  let start = Math.floor(instant / 1000), end = start + 48 * 3600
  while (end - start > 1) {
    const middle = Math.floor((start + end) / 2)
    if (localDate.format(middle * 1000) === date) start = middle
    else end = middle
  }
  return guard(env, 'stale', 'unixepoch() < ?', end)
}
