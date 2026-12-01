import type { Bindings } from '../../auth.server'
import { can, requireOwner, type Actor } from '../actor'
import { all, auditRead, commit, guard, insist, newId, now, one, sha256Hex, stmt } from '../core'
import { requireDate } from '../dates'
import type { Input } from '../input'
import { blockedBy } from '../workflow-plan'
import { signedW4, W4_ACTION, W4_YEAR } from './form'

export const w4Path = (caseId: string) => `/app/tax-forms/${caseId}`
export const retainedW4Path = (id: number) => `/app/retention/retained/w4/${id}.pdf`
export const handlesW4 = (actor: Actor) => can(actor, 'payroll.handoff') && can(actor, 'pay.read')
const receivesFor = (actor: Actor, person: string) => handlesW4(actor) && actor.personId !== person

const PAYROLL_AUTHORITY = `(o.role='owner' OR (SELECT COUNT(*) FROM wl_effective_permissions p
  WHERE p.member_id=m.id AND p.permission IN ('payroll.handoff','pay.read'))=2)`
const LIVE_SESSION = `FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
  JOIN wl_agent_people b ON b.operator_id=o.id JOIN wl_members m ON m.id=b.member_id
  WHERE s.id=? AND m.id=? AND m.status='active' AND o.status='active' AND s.revoked_at IS NULL
  AND s.operator_version=o.version AND s.expires_at>?`

const CASE_TASK = `FROM wl_cases c JOIN wl_case_tasks t ON t.case_id=c.id
  JOIN wl_periods e ON e.id=c.period_id JOIN wl_people p ON p.id=c.person_id
  WHERE c.kind='joiner' AND t.action='${W4_ACTION}' AND t.superseded_at IS NULL`
const NO_NEWER = 'NOT EXISTS(SELECT 1 FROM wl_w4_versions n WHERE n.case_id=v.case_id AND n.version>v.version)'
const VERSIONS = `FROM wl_w4_versions v LEFT JOIN wl_w4_receipts r ON r.version_id=v.id`

interface W4Case {
  id: string
  person_id: string
  legal_name: string
  start_date: string
  end_date: string | null
  case_status: string
  revision: string
  task_id: string
  task_status: string
  dependencies: string
}

interface W4Version {
  id: string
  version: number
  form_year: number
  signed_at: number
  signed_on: string
  recorded_at: number | null
  effective_on: string | null
}

const canSign = (item: W4Case, actor: Actor) => actor.personId === item.person_id
  && (!item.end_date || item.end_date >= actor.today)
  && (item.task_status === 'done' || item.case_status === 'open')

async function w4Case(env: Bindings, id: string) {
  return await one<W4Case>(env, `SELECT c.id,c.person_id,c.status AS case_status,c.revision,p.legal_name,e.start_date,e.end_date,
    t.id AS task_id,t.status AS task_status,t.dependencies ${CASE_TASK} AND c.id=? ORDER BY t.position DESC LIMIT 1`, id)
}

export async function w4Forms(env: Bindings, actor: Actor) {
  const rows = await all<{ id: string; legal_name: string; start_date: string; version: number | null; recorded_at: number | null }>(env, `
    SELECT c.id,p.legal_name,e.start_date,v.version,r.recorded_at
    FROM wl_cases c JOIN wl_people p ON p.id=c.person_id JOIN wl_periods e ON e.id=c.period_id
    LEFT JOIN wl_w4_versions v ON v.case_id=c.id AND ${NO_NEWER}
    LEFT JOIN wl_w4_receipts r ON r.version_id=v.id
    WHERE c.kind='joiner' AND ((c.person_id IS ? AND (v.id IS NOT NULL OR EXISTS(
      SELECT 1 FROM wl_case_tasks t WHERE t.case_id=c.id AND t.action=? AND t.superseded_at IS NULL
    ))) OR (?=1 AND v.id IS NOT NULL))
    ORDER BY r.recorded_at IS NOT NULL,e.start_date DESC,c.id`, actor.personId, W4_ACTION, Number(handlesW4(actor)))
  return rows.map(row => ({ id: row.id, name: row.legal_name, startDate: row.start_date, version: row.version, receivedAt: row.recorded_at, href: w4Path(row.id) }))
}

export async function w4Detail(env: Bindings, actor: Actor, caseId: string) {
  const item = await w4Case(env, caseId)
  insist(item && (actor.personId === item.person_id || handlesW4(actor)), 'not_found', 404)
  const records = await all<W4Version>(env, `SELECT v.id,v.version,v.form_year,v.signed_at,v.signed_on,r.recorded_at,r.effective_on
    ${VERSIONS} WHERE v.case_id=? ORDER BY v.version DESC`, caseId)
  insist(actor.personId === item.person_id || records.length, 'not_found', 404)
  const blocked = canSign(item, actor) && (await blockedBy(env, { case_id: caseId, dependencies: item.dependencies })).length > 0
  return {
    id: item.id, name: item.legal_name, startDate: item.start_date, formYear: W4_YEAR,
    canSign: canSign(item, actor) && !blocked,
    blocked,
    canReceive: receivesFor(actor, item.person_id),
    versions: records.map(record => ({
      id: record.id, version: record.version, formYear: record.form_year, signedAt: record.signed_at, signedOn: record.signed_on,
      receivedAt: record.recorded_at, effectiveOn: record.effective_on, pdf: `/app/tax-forms/${record.id}.pdf`,
    })),
  }
}

export async function signW4(env: Bindings, actor: Actor, input: Input) {
  const caseId = input.text('case', { max: 100 })
  const previous = input.text('previous', { max: 100, optional: true })
  const item = await w4Case(env, caseId)
  insist(item && item.person_id === actor.personId, 'not_found', 404)
  insist(canSign(item, actor), 'w4_signing_closed', 409)

  const latest = await one<{ id: string; version: number }>(env, 'SELECT id,version FROM wl_w4_versions WHERE case_id=? ORDER BY version DESC LIMIT 1', caseId)
  insist(previous === (latest?.id ?? ''), 'w4_version_changed', 409)
  insist(!(await blockedBy(env, { case_id: caseId, dependencies: item.dependencies })).length, 'dependencies_open', 409)

  const pdf = await signedW4(input, actor.today)
  const sha256 = await sha256Hex(pdf)
  const id = newId(), version = (latest?.version ?? 0) + 1, at = now()
  await commit(env, [
    guard(env, 'stale', `EXISTS(SELECT 1 ${LIVE_SESSION} AND m.person_id=?)`, actor.sessionId, actor.id, at, item.person_id),
    guard(env, 'stale', `EXISTS(SELECT 1 ${CASE_TASK} AND c.id=? AND t.id=? AND c.revision=?
      AND (e.end_date IS NULL OR e.end_date>=?) AND (t.status='done' OR c.status='open'))`, caseId, item.task_id, item.revision, actor.today),
    guard(env, 'stale', `NOT EXISTS(SELECT 1 FROM wl_case_tasks t JOIN json_each(t.dependencies) j
      JOIN wl_case_tasks d ON d.id=j.value AND d.case_id=t.case_id
      WHERE t.id=? AND d.status<>'done' AND d.superseded_at IS NULL)`, item.task_id),
    guard(env, 'stale', `COALESCE((SELECT id FROM wl_w4_versions WHERE case_id=? ORDER BY version DESC LIMIT 1),'')=?`, caseId, previous),
    stmt(env, `INSERT INTO wl_w4_versions(id,case_id,version,form_year,signed_by,signed_at,signed_on,pdf,sha256)
      VALUES(?,?,?,?,?,?,?,?,?)`, id, caseId, version, W4_YEAR, actor.id, at, actor.today, pdf.buffer, sha256),
    stmt(env, `UPDATE wl_case_tasks SET status='done',failure=NULL,completed_by=?,completed_at=? WHERE id=? AND status='open'`, actor.id, at, item.task_id),
    ...(item.task_status === 'open' ? [stmt(env, 'UPDATE wl_cases SET revision=? WHERE id=?', newId(), caseId)] : []),
  ], { actor: actor.id, action: 'w4.sign', subject: item.person_id, detail: { case: caseId, versionId: id, version, formYear: W4_YEAR } })
  return { id, version, pdf: `/app/tax-forms/${id}.pdf` }
}

export async function receiveW4(env: Bindings, actor: Actor, input: Input) {
  insist(handlesW4(actor), 'forbidden', 403)
  const id = input.text('version', { max: 100 })
  const item = await one<{ case_id: string; person_id: string; signed_on: string; start_date: string; latest: number; recorded_at: number | null }>(env, `
    SELECT v.case_id,c.person_id,v.signed_on,e.start_date,${NO_NEWER} AS latest,r.recorded_at ${VERSIONS}
    JOIN wl_cases c ON c.id=v.case_id JOIN wl_periods e ON e.id=c.period_id WHERE v.id=?`, id)
  insist(item, 'not_found', 404)
  insist(receivesFor(actor, item.person_id), 'forbidden', 403)
  insist(item.latest, 'w4_version_changed', 409)
  insist(item.recorded_at === null, 'w4_already_received', 409)
  const effectiveOn = requireDate(input.text('effectiveOn', { max: 10 }), 'invalid_effectiveOn')
  insist(effectiveOn >= item.start_date && effectiveOn >= item.signed_on, 'w4_effective_too_early')
  const at = now()
  await commit(env, [
    guard(env, 'stale', `EXISTS(SELECT 1 ${LIVE_SESSION} AND m.person_id IS NOT ? AND ${PAYROLL_AUTHORITY})`, actor.sessionId, actor.id, at, item.person_id),
    guard(env, 'stale', `EXISTS(SELECT 1 FROM wl_w4_versions v WHERE v.id=? AND ${NO_NEWER})`, id),
    guard(env, 'stale', 'NOT EXISTS(SELECT 1 FROM wl_w4_receipts WHERE version_id=?)', id),
    stmt(env, 'INSERT INTO wl_w4_receipts(version_id,recorded_by,recorded_at,effective_on) VALUES(?,?,?,?)', id, actor.id, at, effectiveOn),
  ], { actor: actor.id, action: 'w4.receive', subject: item.person_id, detail: { case: item.case_id, versionId: id } })
  return { id, receivedAt: at, effectiveOn }
}

export async function w4File(env: Bindings, actor: Actor, id: string) {
  const record = await one<{ person_id: string; form_year: number; version: number; pdf: number[]; sha256: string }>(env, `
    SELECT c.person_id,v.form_year,v.version,v.pdf,v.sha256 FROM wl_w4_versions v
    JOIN wl_cases c ON c.id=v.case_id WHERE v.id=? AND (c.person_id IS ? OR ?=1)`, id, actor.personId, Number(handlesW4(actor)))
  insist(record, 'not_found', 404)
  const bytes = await checkedBytes(new Uint8Array(record.pdf), record.sha256)
  await auditRead(env, actor.id, 'w4.pdf.read', record.person_id, { versionId: id })
  return pdfAttachment(bytes, record.form_year, record.version)
}

export async function retainedW4File(env: Bindings, actor: Actor, id: string) {
  requireOwner(actor)
  const record = await one<{ pdf: string; sha256: string; form_year: number; version: number }>(env, `
    SELECT json_extract(row_json,'$.pdf') AS pdf, json_extract(row_json,'$.sha256') AS sha256,
      json_extract(row_json,'$.form_year') AS form_year, json_extract(row_json,'$.version') AS version
    FROM wl_retained_records WHERE id=? AND store='w4_versions'`, id)
  insist(record, 'not_found', 404)
  insist(record.pdf && record.pdf.length % 2 === 0 && !/[^0-9A-F]/.test(record.pdf), 'w4_file_unavailable', 503)
  const bytes = new Uint8Array(record.pdf.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(record.pdf.slice(i * 2, i * 2 + 2), 16)
  await checkedBytes(bytes, record.sha256)
  await auditRead(env, actor.id, 'w4.retained.pdf.read', 'employer', { retainedId: id })
  return pdfAttachment(bytes, record.form_year, record.version)
}

async function checkedBytes(bytes: Uint8Array<ArrayBuffer>, sha256: string) {
  insist(await sha256Hex(bytes) === sha256, 'w4_file_unavailable', 503)
  return bytes
}

function pdfAttachment(bytes: Uint8Array<ArrayBuffer>, formYear: number, version: number) {
  return new Response(bytes, { headers: {
    'content-type': 'application/pdf',
    'content-disposition': `attachment; filename="W-4-${formYear}-v${version}.pdf"`,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  } })
}

export async function pendingW4Receipts(env: Bindings) {
  return await all<{ id: string; case_id: string; person_id: string; signed_at: number }>(env, `
    SELECT v.id,v.case_id,c.person_id,v.signed_at ${VERSIONS} JOIN wl_cases c ON c.id=v.case_id
    WHERE r.version_id IS NULL AND ${NO_NEWER}`)
}
