// One immutable election per approved life-event request. Carrier evidence is a separate receipt.
import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { all, auditRead, commit, guard, insist, newId, now, one, stmt } from '../core'
import { addDays, requireDate } from '../dates'
import { fileResponse } from '../files'
import type { Input } from '../input'
import { liveApprovalActor } from '../levels/approvals'
import { readsBenefits, reviewsBenefits } from './access'

type FileKind = 'evidence' | 'confirmation'
type ElectionStatus = 'pending' | 'rejected' | 'recorded_unconfirmed' | 'carrier_confirmed'

interface Election {
  id: string
  personId: string
  requestedBy: string
  dueDate: string
  eventType: 'marriage' | 'birth'
  eventDate: string
  dependentName: string
  dependentBirthDate: string
  carrier: string
  plan: string
  effectiveDate: string
  outcome: 'approved' | 'rejected' | null
  comment: string | null
  confirmationReference: string | null
  confirmedAt: number | null
}

const electionSelect = `SELECT c.id,c.person_id AS personId,c.requested_by AS requestedBy,c.due_date AS dueDate,
  e.event_type AS eventType,e.event_date AS eventDate,e.dependent_name AS dependentName,
  e.dependent_birth_date AS dependentBirthDate,e.carrier,e.plan,e.effective_date AS effectiveDate,
  d.outcome,d.comment,f.reference AS confirmationReference,f.recorded_at AS confirmedAt
  FROM wl_benefit_life_events e JOIN wl_self_changes c ON c.id=e.change_id
  LEFT JOIN wl_self_decisions d ON d.change_id=c.id
  LEFT JOIN wl_benefit_files f ON f.change_id=c.id AND f.kind='confirmation'`

const canReview = (actor: Actor, row: Election) =>
  actor.id !== row.requestedBy && reviewsBenefits(actor, row.personId)

function status(row: Pick<Election, 'outcome' | 'confirmedAt'>): ElectionStatus {
  if (row.outcome === 'approved') return row.confirmedAt !== null ? 'carrier_confirmed' : 'recorded_unconfirmed'
  return row.outcome ?? 'pending'
}

async function electionFor(env: Bindings, actor: Actor, id: string) {
  const row = await one<Election>(env, `${electionSelect} WHERE c.id=?`, id)
  insist(row && readsBenefits(actor, row.personId), 'not_found', 404)
  return row
}

// Storing small evidence files alongside their custody records gives submission and
// confirmation one transaction each, including retries and refused concurrent writes.
async function evidenceStatement(env: Bindings, actor: Actor, input: Input, id: string, kind: FileKind, reference: string | null = null) {
  const file = (await input.file('file', { maxBytes: 1_000_000 }))!
  const base64 = btoa(Array.from(file.bytes, byte => String.fromCharCode(byte)).join(''))
  return stmt(env, 'INSERT INTO wl_benefit_files VALUES (?,?,?,?,?,?,?,?)',
    id, kind, file.filename, file.bytes.length, base64, reference, actor.id, now())
}

const date = (input: Input, field: string) => requireDate(input.text(field), `invalid_${field}`)
const coverageFields = ['dependentName', 'dependentBirthDate', 'carrier', 'plan', 'effectiveDate'] as const

function coverage(input: Input) {
  return {
    dependentName: input.text('dependentName', { max: 160 }),
    dependentBirthDate: date(input, 'dependentBirthDate'),
    carrier: input.text('carrier', { max: 160 }),
    plan: input.text('plan', { max: 160 }),
    effectiveDate: date(input, 'effectiveDate'),
  }
}

export async function requestBenefitsChange(env: Bindings, actor: Actor, input: Input) {
  input.only(['returnTo', 'eventType', 'eventDate', ...coverageFields, 'file'])
  const live = await liveApprovalActor(env, actor)
  actor = live.actor
  const person = actor.personId
  insist(person, 'person_required', 403)
  const eventType = input.text('eventType'), eventDate = date(input, 'eventDate')
  insist(eventType === 'marriage' || eventType === 'birth', 'invalid_event_type')
  const proposed = coverage(input)
  insist(eventDate <= actor.today, 'event_in_future')
  insist(proposed.effectiveDate >= eventDate, 'coverage_before_event')
  insist(eventType === 'birth' ? proposed.dependentBirthDate === eventDate : proposed.dependentBirthDate <= eventDate, 'invalid_dependentBirthDate')
  const id = newId(), at = now()
  await commit(env, [
    ...live.guards,
    guard(env, 'person_unavailable', `NOT EXISTS(SELECT 1 FROM wl_erasure_requests WHERE person_id=? AND receipt_id IS NOT NULL)`, person),
    guard(env, 'election_already_requested', `NOT EXISTS(
      SELECT 1 FROM wl_benefit_life_events e JOIN wl_self_changes c ON c.id=e.change_id
      LEFT JOIN wl_self_decisions d ON d.change_id=c.id
      WHERE c.person_id=? AND e.dependent_name=? COLLATE NOCASE AND e.dependent_birth_date=?
      AND e.carrier=? COLLATE NOCASE AND e.plan=? COLLATE NOCASE AND e.effective_date=?
      AND COALESCE(d.outcome,'pending')!='rejected')`,
      person, proposed.dependentName, proposed.dependentBirthDate, proposed.carrier, proposed.plan, proposed.effectiveDate),
    stmt(env, `INSERT INTO wl_self_changes
      (id,person_id,kind,before_json,after_json,source_revision,requested_by,requested_at,due_date)
      VALUES (?,?,'benefits','null','null','',?,?,?)`, id, person, actor.id, at, addDays(actor.today, 7)),
    stmt(env, 'INSERT INTO wl_benefit_life_events VALUES (?,?,?,?,?,?,?,?)',
      id, eventType, eventDate, proposed.dependentName, proposed.dependentBirthDate, proposed.carrier, proposed.plan, proposed.effectiveDate),
    await evidenceStatement(env, actor, input, id, 'evidence'),
  ], { actor: actor.id, action: 'benefits.request', subject: id, detail: { person } })
  return { id, status: 'pending' }
}

export async function confirmBenefitsChange(env: Bindings, actor: Actor, input: Input) {
  input.only(['returnTo', 'change', ...coverageFields, 'reference', 'file'])
  const live = await liveApprovalActor(env, actor)
  const row = await electionFor(env, live.actor, input.text('change'))
  insist(canReview(live.actor, row), 'forbidden', 403)
  insist(status(row) === 'recorded_unconfirmed', 'election_not_awaiting_confirmation', 409)
  const reported = coverage(input)
  insist(coverageFields.every(field => row[field] === reported[field]), 'carrier_confirmation_mismatch', 409)
  const receipt = await evidenceStatement(env, live.actor, input, row.id, 'confirmation', input.text('reference', { max: 200 }))
  await commit(env, [
    ...live.guards,
    guard(env, 'election_not_awaiting_confirmation', `EXISTS(SELECT 1 FROM wl_self_decisions WHERE change_id=? AND outcome='approved')
      AND NOT EXISTS(SELECT 1 FROM wl_benefit_files WHERE change_id=? AND kind='confirmation')`, row.id, row.id),
    receipt,
  ], { actor: live.actor.id, action: 'benefits.confirm', subject: row.id, detail: { person: row.personId } })
  return { id: row.id, status: 'carrier_confirmed' }
}

export async function benefitsList(env: Bindings, actor: Actor) {
  const rows = await all<Pick<Election, 'id' | 'personId' | 'outcome' | 'confirmedAt' | 'effectiveDate' | 'eventType'>>(env,
    `SELECT c.id,c.person_id AS personId,d.outcome,f.recorded_at AS confirmedAt,e.effective_date AS effectiveDate,e.event_type AS eventType
    FROM wl_benefit_life_events e JOIN wl_self_changes c ON c.id=e.change_id
    LEFT JOIN wl_self_decisions d ON d.change_id=c.id
    LEFT JOIN wl_benefit_files f ON f.change_id=c.id AND f.kind='confirmation'
    ORDER BY c.requested_at DESC,c.id`)
  const readable = rows.filter(row => readsBenefits(actor, row.personId))
  if (readable.some(row => row.personId !== actor.personId)) await auditRead(env, actor.id, 'benefits.read', 'list')
  return readable.map(({ id, personId, effectiveDate, eventType, ...decision }) => ({
    id, personId, effectiveDate, eventType, status: status(decision),
  }))
}

export async function benefitsChange(env: Bindings, actor: Actor, id: string) {
  const row = await electionFor(env, actor, id)
  const files = await all<{ kind: FileKind; filename: string; size: number }>(env,
    `SELECT kind,filename,size FROM wl_benefit_files
    WHERE change_id=? AND (kind='evidence' OR ? IS NOT NULL) ORDER BY kind DESC`, id, row.confirmedAt)
  await auditRead(env, actor.id, 'benefits.read', id)
  return { ...row, status: status(row), files, mayReview: canReview(actor, row) }
}

export async function benefitsFile(env: Bindings, actor: Actor, id: string, kind: string) {
  await electionFor(env, actor, id)
  const file = await one<{ filename: string; size: number; content_base64: string }>(env,
    'SELECT filename,size,content_base64 FROM wl_benefit_files WHERE change_id=? AND kind=?', id, kind)
  insist(file, 'not_found', 404)
  const bytes = Uint8Array.from(atob(file.content_base64), character => character.charCodeAt(0))
  insist(bytes.length === file.size, 'file_integrity', 503)
  await auditRead(env, actor.id, 'benefits.file.read', id, { kind })
  return fileResponse(bytes, file.filename)
}

export function benefitsAwaitingConfirmation(env: Bindings, person?: string) {
  return all<{ id: string; person_id: string; requested_by: string; decided_at: number }>(env,
    `SELECT c.id,c.person_id,c.requested_by,d.decided_at
    FROM wl_benefit_life_events e JOIN wl_self_changes c ON c.id=e.change_id
    JOIN wl_self_decisions d ON d.change_id=c.id AND d.outcome='approved'
    WHERE NOT EXISTS(SELECT 1 FROM wl_benefit_files f WHERE f.change_id=c.id AND f.kind='confirmation')
    ${person ? 'AND c.person_id=?' : ''}`, ...(person ? [person] : []))
}
