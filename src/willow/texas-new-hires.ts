import type { Bindings } from '../auth.server'
import { can, type Actor } from './actor'
import { all, auditRead, commit, guard, insist, newId, now, one, stmt } from './core'
import type { Input } from './input'

export const TEXAS_NEW_HIRES_PATH = '/app/texas-new-hires'
export const TEXAS_NEW_HIRE_WORK_KIND = 'texas-new-hire'
export const TEXAS_REPORTING_GUIDE = 'https://www.texasattorneygeneral.gov/child-support/employers/new-hire-reporting'
export const managesTexasNewHires = (actor: Actor) => can(actor, 'people.manage')

// A mover's new terms or an employment-type rollover do not start a joiner case.
// The Texas work state belongs to the terms in force on the period's first day.
const PENDING = `FROM wl_periods p
  JOIN wl_people person ON person.id = p.person_id
  JOIN wl_terms t ON t.id = (
    SELECT initial.id FROM wl_terms initial
    WHERE initial.period_id = p.id AND initial.status = 'active' AND initial.effective_from <= p.start_date
    ORDER BY initial.effective_from DESC LIMIT 1
  )
  JOIN wl_locations location ON location.id = t.location_id AND location.work_state = 'TX'
  LEFT JOIN wl_period_entities assigned ON assigned.period_id = p.id
  LEFT JOIN wl_legal_entities entity ON entity.id = assigned.entity_id
  WHERE EXISTS (SELECT 1 FROM wl_cases c WHERE c.period_id = p.id AND c.kind = 'joiner')
    AND NOT EXISTS (SELECT 1 FROM wl_texas_new_hire_receipts r WHERE r.period_id = p.id)
    AND NOT EXISTS (SELECT 1 FROM wl_erasure_requests r WHERE r.person_id = p.person_id AND r.receipt_id IS NOT NULL)
    AND NOT EXISTS (
      SELECT 1 FROM wl_periods prior
      JOIN wl_period_entities prior_entity ON prior_entity.period_id = prior.id AND prior_entity.entity_id = entity.id
      WHERE prior.person_id = p.person_id AND prior.start_date < p.start_date
        AND prior.end_date >= date(p.start_date, '-60 days')
    )`

type PendingHire = { id: string; personId: string; startDate: string; entityId: string | null }
type Hire = PendingHire & { employeeName: string; entityName: string | null }
type Report = Hire & {
  dueDate: string; status: 'pending' | 'filed'; receipt: string | null; recordedAt: number | null; revision: string | null
}

const PENDING_FIELDS = 'p.id, p.person_id AS personId, p.start_date AS startDate, entity.id AS entityId'
const HIRE_FIELDS = `${PENDING_FIELDS}, person.legal_name AS employeeName, entity.name AS entityName`
const DUE_DATE = "date(p.start_date, '+20 days')"
const REVISION = "(COALESCE(entity.id, '') || ':' || p.start_date || ':' || t.id || ':' || person.revision)"
const REPORTS = `SELECT ${HIRE_FIELDS}, ${DUE_DATE} AS dueDate, 'pending' AS status,
    NULL AS receipt, NULL AS recordedAt, ${REVISION} AS revision
  ${PENDING}
  UNION ALL
  SELECT p.id, p.person_id, r.start_date, r.entity_id, r.employee_name, r.entity_name, r.due_date, 'filed',
    r.receipt, r.recorded_at, NULL
  FROM wl_texas_new_hire_receipts r JOIN wl_periods p ON p.id = r.period_id
  WHERE NOT EXISTS (SELECT 1 FROM wl_erasure_requests e WHERE e.person_id = p.person_id AND e.receipt_id IS NOT NULL)`

export async function pendingTexasHires(env: Bindings, personId?: string) {
  const subject = personId === undefined ? '' : ' AND p.person_id = ?'
  return all<PendingHire & { dueDate: string }>(env, `SELECT ${PENDING_FIELDS}, ${DUE_DATE} AS dueDate ${PENDING}${subject}`,
    ...(personId === undefined ? [] : [personId]))
}

export async function refreshTexasFilingDeadline(env: Bindings, source: string, due: string) {
  const period = source.slice(TEXAS_NEW_HIRE_WORK_KIND.length + 1)
  // Keep a deliberate follow-up schedule and refuse a date read before a concurrent correction.
  await stmt(env, `UPDATE wl_work_schedule SET due_date = ?, revision = ?, updated_at = ?
    WHERE source = ? AND updated_by = 'system' AND due_date <> ?
      AND EXISTS (SELECT 1 ${PENDING} AND p.id = ? AND ${DUE_DATE} = ?)`,
  due, newId(), now(), source, due, period, due).run()
}

function reportSummary(report: Omit<Report, 'receipt' | 'recordedAt' | 'revision'>) {
  const { id, personId, employeeName, entityId, entityName, startDate, dueDate, status } = report
  return { id, personId, employeeName, legalEntity: entityId ? { id: entityId, name: entityName! } : null, startDate, dueDate, status }
}

export async function texasNewHires(env: Bindings, actor: Actor) {
  insist(managesTexasNewHires(actor), 'not_found', 404)
  const reports = await all<Omit<Report, 'receipt' | 'recordedAt' | 'revision'>>(env,
    `SELECT id, personId, startDate, entityId, employeeName, entityName, dueDate, status
      FROM (${REPORTS}) ORDER BY status DESC, dueDate, employeeName, id`)
  return reports.map(reportSummary)
}

export async function texasNewHire(env: Bindings, actor: Actor, id: string) {
  insist(managesTexasNewHires(actor), 'not_found', 404)
  const report = await one<Report>(env, `SELECT * FROM (${REPORTS}) WHERE id = ?`, id)
  insist(report, 'not_found', 404)
  if (report.status === 'filed') await auditRead(env, actor.id, 'texasNewHire.read', report.personId, { period: id })
  return { ...reportSummary(report), receipt: report.receipt ? { reference: report.receipt, recordedAt: report.recordedAt! } : null, revision: report.revision }
}

export async function recordTexasNewHireReceipt(env: Bindings, actor: Actor, input: Input) {
  insist(managesTexasNewHires(actor), 'forbidden', 403)
  const id = input.text('period', { max: 100 })
  const hire = await one<Hire & { dueDate: string; revision: string }>(env,
    `SELECT ${HIRE_FIELDS}, ${DUE_DATE} AS dueDate, ${REVISION} AS revision ${PENDING} AND p.id = ?`, id)
  insist(hire, 'stale', 409)
  insist(hire.entityId, 'entity_required', 409)
  insist(input.text('revision') === hire.revision, 'stale', 409)
  const receipt = input.text('receipt', { max: 120 })
  await commit(env, [
    guard(env, 'access_changed', `EXISTS (
      SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id = s.operator_id
      JOIN wl_agent_people b ON b.operator_id = o.id JOIN wl_members m ON m.id = b.member_id
      WHERE s.id = ? AND m.id = ? AND s.revoked_at IS NULL AND s.expires_at > ?
        AND s.operator_version = o.version AND o.status = 'active' AND m.status = 'active'
        AND (o.role = 'owner' OR EXISTS (
          SELECT 1 FROM wl_effective_permissions perm WHERE perm.member_id = m.id AND perm.permission = 'people.manage'
        ))
    )`, actor.sessionId, actor.id, now()),
    guard(env, 'stale', `EXISTS (SELECT 1 ${PENDING} AND p.id = ? AND ${REVISION} = ?)`, id, hire.revision),
    stmt(env, `INSERT INTO wl_texas_new_hire_receipts
      (period_id, entity_id, entity_name, employee_name, start_date, due_date, receipt, recorded_by, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, hire.entityId, hire.entityName, hire.employeeName,
    hire.startDate, hire.dueDate, receipt, actor.id, now()),
  ], { actor: actor.id, action: 'texasNewHire.receipt', subject: hire.personId, detail: { period: id, entity: hire.entityId } })
  return { id, status: 'filed' as const }
}
