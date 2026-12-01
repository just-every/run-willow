import { requireNoAgentCustody } from '../agent-door/custody'
// DATA-002 erasure requests and the read-only preview. The preview classifies every store in
// the inventory for one former worker, binds the result in a digest, and writes nothing but
// its audit row. The owner confirms that digest; a changed preview is refused as stale.
import type { Bindings } from '../../auth.server'
import { can, employerZone, requireOwner, type Actor } from '../actor'
import { all, auditRead, commit, guard, insist, newId, now, one, sha256Hex, stmt } from '../core'
import { isDate, today as dayOf } from '../dates'
import type { Input } from '../input'
import { pendingTexasHires } from '../texas-new-hires'
import { holds, type Hold } from './holds'
import { CATEGORY_SIGNATURE_STORES, signingCategories, signingCategoryStores } from './signatures'
import { unclaimedFiles } from './blob-custody'
import { selectImportErasure } from './import-custody'
import { candidateMailCopies } from './providers'
import { AUTHORED_STORES, DYNAMIC, OUT_OF_SCOPE, STORES, type Store } from './inventory'
import { CLASSES, TABLE_VERSION, classExpiry, type ClassKey, type Contractor } from './rules'
import { adoption, contractorStatus, mappings, stateRules, stateRuleYears } from './settings'

export const SOURCES = ['own_request', 'retention_expiry', 'counsel', 'other'] as const

export async function openRequest(env: Bindings, actor: Actor, input: Input) {
  insist(can(actor, 'people.manage'), 'forbidden', 403)
  input.only(['person', 'application', 'preboarding', 'source', 'receivedOn', 'returnTo'])
  const source = input.text('source', { max: 24 }), receivedOn = input.text('receivedOn', { max: 10 })
  const person = input.text('person', { optional: true, max: 64 }) || null, application = input.text('application', { optional: true, max: 64 }) || null
  const preboarding = input.text('preboarding',{optional:true,max:64}) || null
  insist([person,application,preboarding].filter(Boolean).length===1, 'subject_required')
  insist((SOURCES as readonly string[]).includes(source), 'invalid_source')
  insist(isDate(receivedOn) && receivedOn <= actor.today, 'invalid_receivedOn')
  if (person) insist(await one(env, 'SELECT 1 FROM wl_people WHERE id = ?', person), 'not_found', 404)
  else if(preboarding) insist(await one(env,'SELECT 1 FROM wl_preboard_packets WHERE id=?',preboarding),'not_found',404)
  else insist(await one(env, 'SELECT 1 FROM wl_hiring_applications WHERE id = ?', application), 'not_found', 404)
  const column = person ? 'person_id' : preboarding ? 'preboarding_id' : 'application_id', subject = (person ?? application ?? preboarding)!
  insist(!await one(env, `SELECT 1 FROM wl_erasure_requests WHERE ${column} = ? AND status IN ('open', 'confirmed')`, subject), 'request_exists', 409)
  const id = newId()
  await commit(env, [
    guard(env, 'request_exists', `NOT EXISTS (SELECT 1 FROM wl_erasure_requests WHERE ${column} = ? AND status IN ('open', 'confirmed'))`, subject),
    stmt(env, `INSERT INTO wl_erasure_requests (id, ${column}, source, received_on, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, ?)`, id, subject, source, receivedOn, actor.id, now()),
  ], { actor: actor.id, action: 'erasure.request', subject: id, detail: { [person ? 'person' : preboarding ? 'preboarding' : 'application']: subject, source, receivedOn } })
  return { id }
}

export async function withdrawRequest(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  input.only(['request', 'returnTo'])
  const id = input.text('request', { max: 64 })
  insist(await one(env, 'SELECT 1 FROM wl_erasure_requests WHERE id = ?', id), 'not_found', 404)
  await commit(env, [stmt(env, "UPDATE wl_erasure_requests SET status = 'withdrawn' WHERE id = ? AND status IN ('open', 'confirmed')", id)], { actor: actor.id, action: 'erasure.withdraw', subject: id })
  return { id }
}

export async function requests(env: Bindings) {
  return await all<{ id: string; person_id: string | null; application_id: string | null; preboarding_id: string | null; name: string; source: string; received_on: string; status: string; requested_at: number; receipt_id: string | null }>(env,
    `SELECT r.id, r.person_id, r.application_id, r.preboarding_id, COALESCE(p.legal_name, a.name, i.name, rc.label) AS name, r.source, r.received_on, r.status, r.requested_at, r.receipt_id FROM wl_erasure_requests r
     LEFT JOIN wl_people p ON p.id = r.person_id LEFT JOIN wl_hiring_applications a ON a.id = r.application_id LEFT JOIN wl_preboard_packets pb ON pb.id = r.preboarding_id LEFT JOIN wl_preboard_identities i ON i.id=pb.identity_id LEFT JOIN wl_erasure_receipts rc ON rc.id=r.receipt_id ORDER BY r.requested_at DESC`)
}

export interface Item { id: string; table: string; label: string; disposition: 'erased' | 'anonymized' | 'redacted' | 'retained' | 'held'; class: ClassKey | null; rule: string | null; expiry: string | null; hold: string | null; rows: number; blobs: number; bytes: number }
export interface Blocker { kind: string; ref: string; reason: string }

/** Every table that exists must be classified. A new migration that adds a store fails here, not silently. */
async function inventoryCoverage(env: Bindings) {
  const known = new Set([...STORES, ...AUTHORED_STORES].map(store => store.table).concat(DYNAMIC))
  const tables = (await all<{ name: string }>(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'")).map(row => row.name)
  const missing = tables.filter(name => !known.has(name) && !OUT_OF_SCOPE.has(name))
  insist(!missing.length, 'inventory_incomplete', 409, { tables: missing })
  return tables.length
}

export interface Subject { personId: string; memberId: string; workEmail: string; employeeNumber: string; memberEmail: string }
const bindFor = (sql: string, subject: Subject) => {
  const max = Math.max(0, ...[...sql.matchAll(/\?(\d)/g)].map(match => Number(match[1])))
  return [subject.personId, subject.memberId, subject.workEmail, subject.employeeNumber, subject.memberEmail].slice(0, max)
}

async function measure(env: Bindings, store: Pick<Store, 'from' | 'ms' | 'date' | 'blob' | 'inlineBytes'>, subject: Subject, zone: string) {
  const size = store.blob ?? store.inlineBytes
  const sql = `SELECT COUNT(*) AS n, ${store.ms ? `MAX(${store.ms})` : 'NULL'} AS ms, ${store.date ? `MAX(${store.date})` : 'NULL'} AS dt, ${size ? `COALESCE(SUM(${size}), 0)` : '0'} AS bytes FROM ${store.from}`
  const row = (await env.DB.prepare(sql).bind(...bindFor(sql, subject)).first<{ n: number; ms: number | null; dt: string | null; bytes: number }>())!
  const day = row.ms ? dayOf(zone, row.ms) : row.dt
  return { rows: row.n, bytes: row.bytes, blobs: size ? row.n : 0, record: day }
}

export interface Context { today: string; hire: string; end: string; contractor: Contractor; holds: Hold[]; periods: { start: string; end: string | null }[]; personId: string; extra: (cls: ClassKey) => number }

function heldBy(context: Context, cls: ClassKey | null, category: string | null) {
  return context.holds.find(hold => {
    if (hold.scope_kind === 'employer') return true
    if (hold.scope_kind === 'person') return hold.scope_ref === context.personId
    if (hold.scope_kind === 'record_class') return cls !== null && hold.scope_ref === cls
    if (hold.scope_kind === 'document_category') return category !== null && hold.scope_ref === category
    return context.periods.some(period => period.start <= hold.to_date! && (period.end ?? '9999-12-31') >= hold.from_date!)
  })?.id ?? null
}

function classify(context: Context, store: { id: string; table: string; label: string; awaiting?: string }, kind: Store['kind'], cls: ClassKey | null, measured: { rows: number; bytes: number; blobs: number; record: string | null }, category: string | null = null): Item {
  const base = { id: store.id, table: store.table, label: store.label, rows: measured.rows, blobs: measured.blobs, bytes: measured.bytes, class: cls, rule: cls ? CLASSES[cls].citation : null, expiry: null as string | null, hold: null as string | null }
  if (typeof kind === 'object' || cls) {
    const key = cls ?? (kind as { class: ClassKey }).class
    const hold = heldBy(context, key, category)
    if (store.awaiting) return { ...base, class: key, rule: store.awaiting, disposition: hold ? 'held' : 'retained', hold }
    const expiry = classExpiry(key, { hire: context.hire, end: context.end, record: measured.record }, context.contractor, context.extra(key))
    if (hold) return { ...base, class: key, rule: CLASSES[key].citation, expiry, disposition: 'held', hold }
    return { ...base, class: key, rule: CLASSES[key].citation, expiry, disposition: expiry > context.today ? 'retained' : 'erased' }
  }
  const hold = heldBy(context, null, null)
  if (hold) return { ...base, disposition: 'held', hold }
  return { ...base, disposition: kind === 'authored' || kind === 'history' ? 'anonymized' : kind === 'custody' ? 'redacted' : 'erased' }
}

const OPEN_WORK: [string, string, string, string][] = [
  ['open_case', 'wl_cases', "person_id = ?1 AND status = 'open'", 'An open joiner, mover or leaver case'],
  ['open_task', 'wl_case_tasks', "assignee_person_id = ?1 AND status = 'open' AND superseded_at IS NULL", 'Open work assigned to the person'],
  ['pending_leave', 'wl_leave_requests', "person_id = ?1 AND status = 'pending'", 'A pending time-off request'],
  ['pending_proposal', 'wl_proposals', "status = 'pending' AND (instr(plan, ?1) > 0 OR instr(diff, ?1) > 0)", 'A pending employee-change proposal'],
  ['pending_change', 'wl_change_requests', "person_id = ?1 AND status IN ('pending', 'returned')", 'An open change request'],
  ['pending_self_change', 'wl_self_changes', 'person_id = ?1 AND id NOT IN (SELECT change_id FROM wl_self_decisions)', 'An undecided personal-detail change'],
  ['open_alert_task', 'wl_date_alert_tasks', "person_id = ?1 AND status = 'open'", 'An open date-alert review task'],
  ['payroll_exception', 'wl_payroll_batches', "status IN ('draft', 'exported') AND instr(exceptions, ?1) > 0", 'An unresolved payroll exception'],
  ['pending_w4_receipt', 'wl_w4_versions v', `v.case_id IN (SELECT id FROM wl_cases WHERE person_id = ?1)
    AND NOT EXISTS(SELECT 1 FROM wl_w4_versions n WHERE n.case_id=v.case_id AND n.version>v.version)
    AND NOT EXISTS(SELECT 1 FROM wl_w4_receipts r WHERE r.version_id=v.id)`, 'Federal W-4 awaiting payroll receipt'],
]

export const BUSINESS_SEQUENCE = "COALESCE((SELECT MAX(seq) FROM wl_audit WHERE action NOT LIKE '%.read' AND action <> 'erasure.preview'), 0)"

export interface Plan { sequence: number; view: Awaited<ReturnType<typeof previewErasure>>; subject: Subject; person: { id: string; legal_name: string; preferred_name: string | null; work_email: string | null; employee_number: string | null }; member: { id: string; email: string } | null; context: Context }

/** Classifies every store for one person without writing; the preview and the execution share it. */
export async function planErasure(env: Bindings, actor: Actor, personId: string, includePreviewAudit = false) {
  await requireNoAgentCustody(env)
  requireOwner(actor)
  const person = await one<{ id: string; legal_name: string; preferred_name: string | null; work_email: string | null; employee_number: string | null; created_at: number }>(env, 'SELECT id, legal_name, preferred_name, work_email, employee_number, created_at FROM wl_people WHERE id = ?', personId)
  insist(person, 'not_found', 404)
  const sequence = (await one<{ value: number }>(env, `SELECT ${BUSINESS_SEQUENCE} AS value`))!.value
  const examined = await inventoryCoverage(env), zone = await employerZone(env)
  const member = await one<{ id: string; email: string; status: string }>(env, 'SELECT id, email, status FROM wl_members WHERE person_id = ?', personId)
  const subject: Subject = { personId, memberId: member?.id ?? '', workEmail: (person.work_email ?? '').toLowerCase(), employeeNumber: person.employee_number ?? '', memberEmail: (member?.email ?? '').toLowerCase() }
  const periods = await all<{ start: string; end: string | null }>(env, 'SELECT start_date AS start, end_date AS end FROM wl_periods WHERE person_id = ? ORDER BY start_date', personId)
  const [adopted, rules, activeHolds, contractor, mapped] = await Promise.all([adoption(env), stateRules(env), holds(env, { active: true }), contractorStatus(env, actor.today), mappings(env)])
  const blockers: Blocker[] = []
  const unclaimed = await unclaimedFiles(env)
  if (unclaimed) blockers.push({ kind: 'unclaimed_blob_custody', ref: 'FILES', reason: `${unclaimed} loose files have no native, retained or import-plan owner; resolve their custody before erasure` })
  if (periods.some(period => !period.end || period.end >= actor.today)) blockers.push({ kind: 'current_employment', ref: personId, reason: 'The person has a current or future employment period' })
  if (member && (await one(env, "SELECT 1 FROM oa_operators WHERE lower(email) = ? AND role = 'owner'", subject.memberEmail))) blockers.push({ kind: 'owner_account', ref: member.id, reason: 'The owner account cannot be erased' })
  for (const [kind, table, where, reason] of OPEN_WORK) {
    const sql = `SELECT id FROM ${table} WHERE ${where}`
    for (const row of (await env.DB.prepare(sql).bind(personId).all<{ id: string }>()).results) blockers.push({ kind, ref: String(row.id), reason })
  }
  for (const hire of await pendingTexasHires(env, personId)) {
    blockers.push({ kind: 'pending_texas_new_hire', ref: hire.id, reason: 'A Texas new-hire report awaits its filing receipt' })
  }
  if (!adopted) blockers.push({ kind: 'retention_not_adopted', ref: TABLE_VERSION, reason: 'The owner has not adopted the retention table' })
  const states = new Set<string>()
  for (const term of await all<{ location_id: string | null; work_state: string | null }>(env, `SELECT t.location_id, l.work_state FROM wl_terms t JOIN wl_periods p ON p.id = t.period_id LEFT JOIN wl_locations l ON l.id = t.location_id WHERE p.person_id = ? AND t.location_id IS NOT NULL`, personId)) {
    if (!term.work_state) blockers.push({ kind: 'location_state_missing', ref: term.location_id!, reason: 'A work location has no state' })
    else states.add(term.work_state)
  }
  const packet = await one<{ work_state: string }>(env, `SELECT c.work_state FROM wl_preboard_contacts c
    JOIN wl_preboard_packets p ON p.id = c.packet_id WHERE p.linked_person_id = ?`, personId)
  if (packet) states.add(packet.work_state)
  for (const state of states) if (!rules.some(rule => rule.state === state)) blockers.push({ kind: 'state_unconfirmed', ref: state, reason: `The owner has not confirmed retention rules for ${state}` })
  const extra = (cls: ClassKey) => stateRuleYears(rules, states, cls)
  const context: Context = { today: actor.today, hire: periods[0]?.start ?? actor.today, end: periods.reduce((latest, period) => period.end && period.end > latest ? period.end : latest, periods[0]?.start ?? actor.today), contractor, holds: activeHolds, periods, personId, extra }
  const items: Item[] = []
  // A record with no date of its own is as recent as the newest record of its class: a child never outlives its parent's rule.
  const staged: { store: Store; measured: Awaited<ReturnType<typeof measure>> }[] = []
  const latest = new Map<string, string>()
  for (const store of [...STORES, ...AUTHORED_STORES]) {
    if (CATEGORY_SIGNATURE_STORES.has(store.id) && !['signature_files', 'signature_reviews'].includes(store.id)) continue
    const measured = await measure(env, store, subject, zone)
    // The preview itself creates an audit row. Count it in the preview so
    // the first read of an imported person does not invalidate its own digest.
    if (includePreviewAudit && store.id === 'audit') measured.rows++
    if (!measured.rows) continue
    staged.push({ store, measured })
    if (typeof store.kind === 'object' && measured.record && measured.record > (latest.get(store.kind.class) ?? '')) latest.set(store.kind.class, measured.record)
  }
  for (const { store, measured } of staged) {
    const record = measured.record ?? (typeof store.kind === 'object' ? latest.get(store.kind.class) ?? null : null)
    items.push(classify(context, store, store.kind, null, { ...measured, record }))
  }
  for (const category of await signingCategories(env, personId)) {
    const cls = (mapped.get(`document_category:${category.id}`) ?? null) as ClassKey | null
    if (!cls) blockers.push({ kind: 'unmapped_class', ref: category.id, reason: `Signing category “${category.name}” has no retention class` })
    // Use the same latest record date as documents in this category, so child custody cannot expire early.
    const document = await one<{ ms: number | null }>(env, `SELECT MAX(v.uploaded_at) AS ms FROM wl_documents d JOIN wl_document_versions v ON v.document_id=d.id WHERE d.person_id=? AND d.category_id=?`, personId, category.id)
    const record = dayOf(zone, document?.ms ?? category.ms)
    for (const store of signingCategoryStores(category.id)) {
      const measured = await measure(env, store, subject, zone)
      if (!measured.rows) continue
      items.push(cls ? classify(context, store, { class: cls }, cls, { ...measured, record }, category.id)
        : { id: store.id, table: store.table, label: store.label, disposition: 'retained', class: null, rule: null, expiry: null, hold: null, rows: measured.rows, blobs: measured.blobs, bytes: measured.bytes })
    }
  }
  for (const row of await all<{ category: string; name: string; docs: number; versions: number; blobs: number; bytes: number; ms: number | null }>(env, `SELECT d.category_id AS category, c.name, COUNT(DISTINCT d.id) AS docs, COUNT(v.id) AS versions, COUNT(DISTINCT v.sha256) AS blobs, COALESCE(SUM(v.size), 0) AS bytes, MAX(v.uploaded_at) AS ms
      FROM wl_documents d JOIN wl_doc_categories c ON c.id = d.category_id LEFT JOIN wl_document_versions v ON v.document_id = d.id WHERE d.person_id = ? GROUP BY d.category_id, c.name`, personId)) {
    const cls = (mapped.get(`document_category:${row.category}`) ?? null) as ClassKey | null
    const measured = { rows: row.docs + row.versions, blobs: row.blobs, bytes: row.bytes, record: row.ms ? dayOf(zone, row.ms) : null }
    if (!cls) blockers.push({ kind: 'unmapped_class', ref: row.category, reason: `Document category “${row.name}” holds the person's documents and has no retention class` })
    items.push(cls ? classify(context, { id: `documents:${row.category}`, table: 'wl_documents', label: `Documents in “${row.name}” and their versions` }, { class: cls }, cls, measured, row.category)
      : { id: `documents:${row.category}`, table: 'wl_documents', label: `Documents in “${row.name}” and their versions`, disposition: 'retained', class: null, rule: null, expiry: null, hold: null, rows: measured.rows, blobs: measured.blobs, bytes: measured.bytes })
  }
  for (const row of await all<{ id: string; key: string; n: number; ms: number | null }>(env, `SELECT f.id, f.key, COUNT(*) AS n, MAX(v.recorded_at) AS ms FROM wl_custom_field_values v JOIN wl_custom_fields f ON f.id = v.field_id WHERE v.person_id = ? GROUP BY f.id, f.key`, personId)) {
    const cls = (mapped.get(`custom_field:${row.id}`) ?? null) as ClassKey | null
    if (!cls) blockers.push({ kind: 'unmapped_class', ref: row.id, reason: `Custom field “${row.key}” holds the person's values and has no retention class` })
    const measured = { rows: row.n, blobs: 0, bytes: 0, record: row.ms ? dayOf(zone, row.ms) : null }
    items.push(cls ? classify(context, { id: `custom_field:${row.id}`, table: 'wl_custom_field_values', label: `Custom field “${row.key}”` }, { class: cls }, cls, measured)
      : { id: `custom_field:${row.id}`, table: 'wl_custom_field_values', label: `Custom field “${row.key}”`, disposition: 'retained', class: null, rule: null, expiry: null, hold: null, rows: row.n, blobs: 0, bytes: 0 })
  }
  for (const row of await all<{ id: string; key: string; built_in: number; n: number; versions: number; ms: number | null }>(env, `SELECT t.id, t.key, t.built_in, COUNT(DISTINCT r.id) AS n, COUNT(rv.id) AS versions, MAX(rv.recorded_at) AS ms FROM wl_record_rows r JOIN wl_record_tables t ON t.id = r.table_id LEFT JOIN wl_record_row_versions rv ON rv.row_id = r.id WHERE r.person_id = ? GROUP BY t.id, t.key, t.built_in`, personId)) {
    const cls = (row.built_in ? 'personnel' : mapped.get(`record_table:${row.id}`) ?? null) as ClassKey | null
    if (!cls) blockers.push({ kind: 'unmapped_class', ref: row.id, reason: `Record table “${row.key}” holds the person's rows and has no retention class` })
    const measured = { rows: row.n + row.versions, blobs: 0, bytes: 0, record: row.ms ? dayOf(zone, row.ms) : null }
    items.push(cls ? classify(context, { id: `record_table:${row.id}`, table: 'wl_record_rows', label: `Record table “${row.key}”` }, { class: cls }, cls, measured)
      : { id: `record_table:${row.id}`, table: 'wl_record_rows', label: `Record table “${row.key}”`, disposition: 'retained', class: null, rule: null, expiry: null, hold: null, rows: measured.rows, blobs: 0, bytes: 0 })
  }
  // The identity rows stay only as long as something retained or held needs them.
  const needing = items.filter(item => item.disposition === 'retained' || item.disposition === 'held')
  for (const item of items) {
    if (!['people', 'private'].includes(item.id)) continue
    const hold = needing.find(other => other.disposition === 'held')
    const last = needing.some(other => !other.expiry) ? null : needing.map(other => other.expiry!).sort().at(-1) ?? null
    if (hold) Object.assign(item, { disposition: 'held', hold: hold.hold, expiry: last })
    else if (needing.length) Object.assign(item, { disposition: 'retained', expiry: last, rule: 'longest retained rule' })
    else Object.assign(item, { disposition: 'erased', expiry: null })
  }
  items.sort((a, b) => a.id.localeCompare(b.id))
  const copies = await declaredCopies(env, subject, person.created_at)
  const request = await one<{ id: string; status: string; source: string; received_on: string }>(env, "SELECT id, status, source, received_on FROM wl_erasure_requests WHERE person_id = ? AND status IN ('open', 'confirmed')", personId)
  blockers.sort((a, b) => (a.kind + a.ref).localeCompare(b.kind + b.ref))
  const custody = await selectImportErasure(env, { ...subject, legalName: person.legal_name })
  if (custody.pendingBlobs) blockers.push({ kind: 'staged_import_files', ref: 'FILES', reason: 'An affected import still owns loose document files; publish or withdraw that import before erasure' })
  const digest = await sha256Hex(JSON.stringify({ sequence, custody: custody.snapshot, version: TABLE_VERSION, adopted: adopted?.id ?? null, rules: rules.map(rule => rule.id), holds: activeHolds.map(hold => [hold.id, hold.review_date]), contractor, mapped: [...mapped].sort(),
    items: items.map(item => [item.id, item.id.endsWith('audit') || item.id === 'work_history' ? 1 : item.rows, item.blobs, item.bytes, item.disposition, item.class, item.expiry, item.hold]), blockers: blockers.map(blocker => [blocker.kind, blocker.ref]), copies, personId }))
  const total = (disposition: Item['disposition']) => items.filter(item => item.disposition === disposition).reduce((sum, item) => sum + item.rows, 0)
  const view = {
    person: { id: personId, name: person.legal_name }, asOf: actor.today, tableVersion: TABLE_VERSION, adopted: adopted ? { version: adopted.table_version, at: adopted.adopted_at } : null, states: [...states].sort(),
    eligible: !blockers.some(blocker => ['current_employment', 'owner_account'].includes(blocker.kind)), confirmable: blockers.length === 0, blockers, request, examined,
    summary: { rows: items.reduce((sum, item) => sum + item.rows, 0), blobs: items.reduce((sum, item) => sum + item.blobs, 0), bytes: items.reduce((sum, item) => sum + item.bytes, 0), erased: total('erased'), anonymized: total('anonymized'), redacted: total('redacted'), retained: total('retained'), held: total('held') },
    items, copies, digest,
  }
  return { sequence, view, subject, person, member: member ?? null, context }
}

export async function previewErasure(env: Bindings, actor: Actor, personId: string) {
  const { view } = await planErasure(env, actor, personId, true)
  await auditRead(env, actor.id, 'erasure.preview', personId, { digest: view.digest, blockers: view.blockers.length })
  return view
}

/** Outside copies are declared, never claimed removed: exports carry no per-person record, so every earlier export may include the person. */
async function declaredCopies(env: Bindings, subject: Subject, createdAt: number) {
  const exports = (await one<{ n: number; first: number | null }>(env, "SELECT COUNT(*) AS n, MIN(at) AS first FROM wl_audit WHERE (action LIKE '%export%' OR action LIKE '%bundle%') AND at >= ?", createdAt))!
  // Fixed reminders disclose the addressee's email address to the provider.
  const notices = subject.memberId ? (await one<{ n: number }>(env, `SELECT
    (SELECT COUNT(*) FROM wl_notices WHERE recipient = ?1 AND status IN ('accepted', 'development')) +
    (SELECT COUNT(*) FROM wl_work_deliveries WHERE recipient = ?1
      AND (source GLOB 'benefit-enrollment:*' OR source GLOB 'benefit-enrollment-hr:*')
      AND status IN ('accepted', 'claimed', 'uncertain')) AS n`, subject.memberId))!.n : 0
  const payroll = (await one<{ n: number }>(env, "SELECT COUNT(*) AS n FROM wl_payroll_batches WHERE status IN ('exported', 'acknowledged') AND instr(lines, ?1) > 0", subject.personId))!.n
  const sso = subject.memberEmail ? (await one<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM oa_external_identities WHERE operator_id IN (SELECT id FROM oa_operators WHERE lower(email) = ?)', subject.memberEmail))!.n : 0
  const model = (await one<{n:number}>(env,'SELECT COUNT(*) AS n FROM wl_ai_calls WHERE person_id=?',subject.personId))!.n
  const okta = (await one<{n:number}>(env,'SELECT COUNT(*) AS n FROM wl_okta_accounts WHERE person_id=?',subject.personId))!.n
  const webhooks=await all<{endpoint:string;copies:number}>(env,'SELECT w.endpoint,COUNT(*) AS copies FROM wl_webhook_deliveries d JOIN wl_webhooks w ON w.id=d.webhook_id WHERE d.person_id=? AND d.attempts>0 GROUP BY w.endpoint',subject.personId)
  const applications = subject.workEmail ? await all<{ id: string }>(env, 'SELECT id FROM wl_hiring_applications WHERE lower(contact_email)=?', subject.workEmail) : []
  const candidateMail = await candidateMailCopies(env, applications.map(row => row.id))
  return { exports: { count: exports.n, since: exports.first ? new Date(exports.first).toISOString().slice(0, 10) : null, statement: 'Exports and archives made while this person\'s records existed may include them; Willow does not record which people each contained.' },
    providers: [{provider:'Okta (reviewed account attributes)',copies:okta},{provider:'OpenAI (minimized leave inputs)',copies:model},...webhooks.map(row=>({provider:'Webhook destination '+new URL(row.endpoint).origin,copies:row.copies})),{ provider: 'Email notice provider', copies: notices }, ...candidateMail, { provider: 'Payroll provider (exported handoff files)', copies: payroll }, { provider: 'Single sign-on provider (identity link)', copies: sso }].filter(provider => provider.copies > 0) }
}
