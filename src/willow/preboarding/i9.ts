import type { Bindings } from '../../auth.server'
import { can, requireOwner, type Actor } from '../actor'
import { isCredentialActor } from '../api-credentials/principal'
import { all, commit, guard, insist, json, newId, now, one, stmt } from '../core'
import { addDays, requireDate, weekday } from '../dates'
import type { Input } from '../input'
import { employeeFields, I9_ACTIONS, I9_ATTESTATIONS, I9_EDITION, I9_EVERIFY_STATUSES, representativeFields } from './i9-fields'

type Section = 1 | 2
interface I9Case {
  id: string
  person_id: string
  legal_name: string
  anchor_date: string
  representative: string
  section_one_task: string
  section_two_task: string
}
interface SignedRevision {
  section: Section
  version: number
  section_one_version: number | null
  data: string
  signed_name: string
  attestation: string
  form_edition: string
  signed_on: string
  signed_at: number
}

const representativeRight = `(o.role='owner' OR EXISTS(SELECT 1 FROM wl_effective_permissions p
  WHERE p.member_id=m.id AND p.permission='people.manage'))`
const memberOperator = `LEFT JOIN wl_agent_people b ON b.member_id=m.id
  JOIN oa_operators o ON o.id=b.operator_id OR (b.operator_id IS NULL AND lower(o.email)=m.email)`
const eligibleRepresentatives = `FROM wl_members m ${memberOperator}
  WHERE m.status='active' AND o.status='active' AND ${representativeRight}`

export const i9Action = (action: unknown) => I9_ACTIONS.some(value => value === action)

export async function i9Representatives(env: Bindings, person = '') {
  return await all<{ value: string; label: string }>(env, `SELECT m.id AS value,m.name AS label ${eligibleRepresentatives}
    AND m.person_id IS NOT ? ORDER BY m.name,m.id`, person)
}

function sessionGuard(env: Bindings, actor: Actor, condition: string, ...params: unknown[]) {
  return guard(env, 'stale', `EXISTS(SELECT 1 FROM wl_members m ${memberOperator}
    JOIN oa_sessions s ON s.operator_id=o.id WHERE s.id=? AND m.id=? AND m.status='active' AND o.status='active'
    AND s.revoked_at IS NULL AND s.operator_version=o.version AND s.expires_at>? AND (${condition}))`,
  actor.sessionId, actor.id, now(), ...params)
}

export async function i9JoinerStatements(env: Bindings, actor: Actor, input: Input, hire: {
  caseId: string; person: string; start: string; country: string; location: string | null
}) {
  const representative = input.text('i9Representative', { optional: true, max: 100 })
  const requestedDue = input.text('i9Section2Due', { optional: true, max: 10 })
  if (!representative) {
    insist(!requestedDue, 'i9_representative_required')
    return []
  }
  requireOwner(actor)
  insist(!isCredentialActor(actor), 'forbidden', 403)
  insist(hire.country === 'US', 'i9_us_employee_required')
  insist(hire.location && await one(env, 'SELECT 1 FROM wl_locations WHERE id=? AND work_state IS NOT NULL', hire.location), 'i9_us_worksite_required')
  insist((await i9Representatives(env, hire.person)).some(member => member.value === representative), 'i9_invalid_representative')
  let due = hire.start
  if (requestedDue) {
    due = requireDate(requestedDue, 'invalid_i9Section2Due')
    insist(due >= hire.start, 'i9_due_before_start')
  } else {
    for (let businessDays = 0; businessDays < 3;) {
      due = addDays(due, 1)
      if (weekday(due) < 5) businessDays++
    }
  }
  const section1 = newId(), section2 = newId()
  return [
    sessionGuard(env, actor, "o.role='owner'"),
    guard(env, 'stale', "EXISTS(SELECT 1 FROM wl_employer WHERE country='US') AND EXISTS(SELECT 1 FROM wl_locations WHERE id=? AND work_state IS NOT NULL)", hire.location),
    guard(env, 'stale', `EXISTS(SELECT 1 ${eligibleRepresentatives} AND m.id=? AND m.person_id IS NOT ?)`, representative, hire.person),
    ...([
      [section1, 41, 'Sign I-9 Section 1', 'employee', hire.start, I9_ACTIONS[0], '[]', null],
      [section2, 42, 'Examine documents and sign I-9 Section 2', 'hr', due, I9_ACTIONS[1], JSON.stringify([section1]), representative],
    ] as const).map(([id, position, title, assignee, dueDate, action, dependencies, member]) => stmt(env,
      `INSERT INTO wl_case_tasks(id,case_id,position,title,assignee,due_date,evidence_required,action,dependencies,assigned_member_id,created_at,status)
       VALUES(?,?,?,?,?,?,1,?,?,?,?,'open')`, id, hire.caseId, position, title, assignee, dueDate, action, dependencies, member, now())),
  ]
}

async function i9Case(env: Bindings, id: string) {
  const record = await one<I9Case>(env, `SELECT c.id,c.person_id,p.legal_name,c.anchor_date,t2.assigned_member_id AS representative,
    t1.id AS section_one_task,t2.id AS section_two_task FROM wl_cases c JOIN wl_people p ON p.id=c.person_id
    JOIN wl_case_tasks t1 ON t1.case_id=c.id AND t1.action='i9_section1' AND t1.superseded_at IS NULL
    JOIN wl_case_tasks t2 ON t2.case_id=c.id AND t2.action='i9_section2' AND t2.superseded_at IS NULL WHERE c.id=?`, id)
  insist(record, 'not_found', 404)
  return record
}

function access(actor: Actor, record: I9Case) {
  const employee = actor.personId === record.person_id
  const representative = !employee && actor.id === record.representative && can(actor, 'people.manage')
  return { employee, representative }
}

function representativeGuard(env: Bindings, actor: Actor, record: I9Case) {
  return sessionGuard(env, actor, `${representativeRight} AND m.person_id IS NOT ? AND
    EXISTS(SELECT 1 FROM wl_case_tasks WHERE id=? AND assigned_member_id=m.id AND superseded_at IS NULL)`,
  record.person_id, record.section_two_task)
}

const currentVersion = `(SELECT COALESCE(MAX(version),0) FROM wl_i9_revisions WHERE case_id=? AND section=?)`

export async function readI9(env: Bindings, actor: Actor, id: string, query: URLSearchParams) {
  insist(!isCredentialActor(actor), 'not_found', 404)
  const record = await i9Case(env, id)
  const { employee, representative } = access(actor, record)
  insist(employee || representative, 'not_found', 404)
  const versions = await all<{ section: Section; version: number; signed_on: string }>(env,
    'SELECT section,version,signed_on FROM wl_i9_revisions WHERE case_id=? ORDER BY section,version DESC', id)
  const first = versions.find(row => row.section === 1)?.version ?? 0
  const second = versions.find(row => row.section === 2)?.version ?? 0
  const selected = query.get('version')
  const selectedSection = query.get('section')
  const wanted = selected === null ? [first, second] : [selectedSection === '1' ? Number(selected) : 0, selectedSection === '2' ? Number(selected) : 0]
  insist(selected === null || (/^[1-9]\d*$/.test(selected) && versions.some(row => String(row.section) === selectedSection && row.version === Number(selected))), 'not_found', 404)
  const signed = await all<SignedRevision>(env, `SELECT section,version,section_one_version,data,signed_name,attestation,form_edition,signed_on,signed_at
    FROM wl_i9_revisions WHERE case_id=? AND
    ((section=1 AND version=?) OR (section=2 AND version=?)) ORDER BY section`, id, ...wanted)
  const revisions = signed.map(row => ({ section: row.section, version: row.version, sectionOneVersion: row.section_one_version,
    fields: json<Record<string, string>>(row.data, {}), signedName: row.signed_name, signedOn: row.signed_on,
    signedAt: row.signed_at, attestation: row.attestation, edition: row.form_edition }))
  const eVerify = representative && selected === null ? await all<{ version: number; status: string; reference: string; recordedAt: number }>(env,
    'SELECT version,status,reference,recorded_at AS recordedAt FROM wl_i9_everify_events WHERE case_id=? ORDER BY version DESC', id) : undefined
  await commit(env, [employee ? sessionGuard(env, actor, 'm.person_id=?', record.person_id) : representativeGuard(env, actor, record)],
    { actor: actor.id, action: 'i9.read', subject: id, detail: { revisions: signed.map(row => [row.section, row.version]), eVerify: !!eVerify } })
  return { id, employee, representative, name: record.legal_name, startDate: record.anchor_date, first, second, historical: selected !== null, versions, revisions, eVerify }
}

async function sign(env: Bindings, actor: Actor, input: Input, section: Section) {
  insist(!isCredentialActor(actor), 'not_found', 404)
  const record = await i9Case(env, input.text('case', { max: 100 }))
  const { employee, representative } = access(actor, record)
  insist(section === 1 ? employee : representative, 'not_found', 404)
  const version = input.integer('version')!
  const sectionOneVersion = section === 2 ? input.integer('sectionOneVersion')! : null
  const expectedVersion = await one<{ version: number }>(env, `SELECT ${currentVersion} AS version`, record.id, section)
  insist(expectedVersion?.version === version, 'stale', 409)
  if (sectionOneVersion !== null) {
    const first = await one<{ version: number }>(env, `SELECT ${currentVersion} AS version`, record.id, 1)
    insist(first?.version, 'i9_section1_required', 409)
    insist(first.version === sectionOneVersion, 'stale', 409)
  }
  const fields = section === 1 ? employeeFields(input, actor.today) : representativeFields(input)
  const reason = version > 0 ? input.text('correctionReason', { max: 500 }) : ''
  const signedName = input.text('signedName', { max: 200 })
  insist(input.flag('attest'), 'i9_attestation_required')
  const at = now()
  const taskId = section === 1 ? record.section_one_task : record.section_two_task
  const statements = [
    section === 1 ? sessionGuard(env, actor, 'm.person_id=?', record.person_id) : representativeGuard(env, actor, record),
    guard(env, 'stale', `${currentVersion}=?`, record.id, section, version),
    ...(section === 2 ? [
      guard(env, 'stale', `${currentVersion}=?`, record.id, 1, sectionOneVersion),
      guard(env, 'stale', "EXISTS(SELECT 1 FROM wl_case_tasks WHERE id=? AND status='done')", record.section_one_task),
    ] : []),
    stmt(env, `INSERT INTO wl_i9_revisions(case_id,section,version,section_one_version,data,signer_id,signed_name,attestation,form_edition,signed_at,signed_on)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`, record.id, section, version + 1, sectionOneVersion,
    JSON.stringify({ ...fields, correctionReason: reason, ...(section === 2 ? { startDate: record.anchor_date } : {}) }),
    actor.id, signedName, I9_ATTESTATIONS[section], I9_EDITION, at, actor.today),
    stmt(env, "UPDATE wl_case_tasks SET status='done',failure=NULL,completed_by=?,completed_at=? WHERE id=?", actor.id, at, taskId),
  ]
  if (section === 1 && version > 0) statements.push(
    stmt(env, "UPDATE wl_case_tasks SET status='open',completed_by=NULL,completed_at=NULL WHERE id=?", record.section_two_task),
    stmt(env, "UPDATE wl_cases SET status='open',completed_by=NULL,completed_at=NULL,revision=? WHERE id=?", newId(), record.id),
    stmt(env, 'UPDATE wl_work_schedule SET revision=?,updated_at=? WHERE source=?', newId(), at, `i9-task:${record.section_two_task}`),
  )
  else statements.push(stmt(env, 'UPDATE wl_cases SET revision=? WHERE id=?', newId(), record.id))
  await commit(env, statements, { actor: actor.id, action: 'i9.sign', subject: record.id, detail: { section, version: version + 1, sectionOneVersion } })
  return { id: record.id, section, version: version + 1 }
}

export const signI9Section1 = (env: Bindings, actor: Actor, input: Input) => sign(env, actor, input, 1)
export const signI9Section2 = (env: Bindings, actor: Actor, input: Input) => sign(env, actor, input, 2)

export async function rescheduleI9Task(env: Bindings, actor: Actor, taskId: string, due: string) {
  const task = await one<{ case_id: string; action: string; due_date: string }>(env,
    "SELECT case_id,action,due_date FROM wl_case_tasks WHERE id=? AND status='open' AND superseded_at IS NULL", taskId)
  insist(task && i9Action(task.action), 'stale', 409)
  const record = await i9Case(env, task.case_id)
  if (task.action === 'i9_section1') {
    insist(due === record.anchor_date, 'i9_section1_due_on_start')
  } else insist(due >= record.anchor_date, 'i9_due_before_start')
  return [
    task.action === 'i9_section1' ? sessionGuard(env, actor, 'm.person_id=?', record.person_id) : representativeGuard(env, actor, record),
    guard(env, 'stale', "EXISTS(SELECT 1 FROM wl_case_tasks WHERE id=? AND status='open' AND superseded_at IS NULL AND due_date=?)", taskId, task.due_date),
    stmt(env, 'UPDATE wl_case_tasks SET due_date=? WHERE id=?', due, taskId),
  ]
}

export async function recordEVerify(env: Bindings, actor: Actor, input: Input) {
  insist(!isCredentialActor(actor), 'not_found', 404)
  const record = await i9Case(env, input.text('case', { max: 100 }))
  insist(access(actor, record).representative, 'not_found', 404)
  const version = input.integer('version')!
  const status = input.text('status', { max: 20 })
  insist(I9_EVERIFY_STATUSES.some(option => option.value === status), 'invalid_everify_status')
  const reference = input.text('reference', { max: 80 })
  const signed = "SELECT 1 FROM wl_case_tasks WHERE id=? AND status='done'"
  if (version === 0) insist(await one(env, signed, record.section_two_task), 'i9_signatures_required', 409)
  await commit(env, [representativeGuard(env, actor, record),
    guard(env, 'stale', '(SELECT COALESCE(MAX(version),0) FROM wl_i9_everify_events WHERE case_id=?)=?', record.id, version),
    ...(version === 0 ? [guard(env, 'stale', `EXISTS(${signed})`, record.section_two_task)] : []),
    stmt(env, 'INSERT INTO wl_i9_everify_events(case_id,version,status,reference,recorded_by,recorded_at) VALUES(?,?,?,?,?,?)',
      record.id, version + 1, status, reference, actor.id, now()),
  ], { actor: actor.id, action: 'i9.everify', subject: record.id, detail: { version: version + 1 } })
  return { id: record.id, version: version + 1 }
}

export async function assignI9Representative(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  insist(!isCredentialActor(actor), 'forbidden', 403)
  const record = await i9Case(env, input.text('case', { max: 100 }))
  const previous = input.text('previous', { max: 100 }), representative = input.text('representative', { max: 100 })
  insist(record.representative === previous && previous !== representative, 'stale', 409)
  insist((await i9Representatives(env, record.person_id)).some(member => member.value === representative), 'i9_invalid_representative')
  await commit(env, [sessionGuard(env, actor, "o.role='owner'"),
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_case_tasks WHERE id=? AND assigned_member_id=?)', record.section_two_task, previous),
    guard(env, 'stale', `EXISTS(SELECT 1 ${eligibleRepresentatives} AND m.id=? AND m.person_id IS NOT ?)`, representative, record.person_id),
    stmt(env, 'UPDATE wl_case_tasks SET assigned_member_id=? WHERE id=?', representative, record.section_two_task),
    stmt(env, 'UPDATE wl_cases SET revision=? WHERE id=?', newId(), record.id),
  ], { actor: actor.id, action: 'i9.assign', subject: record.id, detail: { representative } })
  return { id: record.id }
}
