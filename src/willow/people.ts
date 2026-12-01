import { selfWriteModes, type SelfField } from './levels/personal'
// Flows 3 and 6: people, employment periods and effective-dated terms.
// A person is separate from each employment period; terms are complete
// versions effective from a date, never edited in place.
import { customValueStatements, customValuesInput } from './custom-fields/store'
import type { Bindings } from '../auth.server'
import { normalizeEmail } from '../modules/operator-auth/index.mjs'
import { can, canAbout, requirePermission, type Actor } from './actor'
import { scopeFence } from './levels/scope'
import { all, commit, guard, insist, newId, now, one, stmt, type Row } from './core'
import { isDate, requireDate } from './dates'
import { CURRENT_TERMS } from './employment'
import { managerChangeGuard } from './organization'
import type { Input } from './input'

export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'casual', 'fixed_term'] as const
export const PRIVATE_FIELDS = ['personal_email', 'phone', 'address', 'date_of_birth', 'emergency_contact'] as const
export type PrivateField = typeof PRIVATE_FIELDS[number]
export const PRIVATE_LABELS: Record<PrivateField, string> = { personal_email: 'Personal email', phone: 'Phone', address: 'Home address', date_of_birth: 'Date of birth', emergency_contact: 'Emergency contact' }

export interface PersonInput { legalName: string; preferredName: string | null; workEmail: string | null; employeeNumber: string | null; private: Record<PrivateField, string | null> }
export interface TermsInput { effectiveFrom: string; jobTitle: string; departmentId: string | null; locationId: string | null; managerPersonId: string | null; scheduleId: string | null; fte: number | null; reason: string }
export interface PayInput { basis: 'salary' | 'hourly' | 'unknown'; amountCents: number | null }

export function readPerson(input: Input): PersonInput {
  const workEmail = input.text('workEmail', { optional: true, max: 254 })
  const normalized = workEmail ? normalizeEmail(workEmail) : null
  insist(!workEmail || normalized, 'invalid_workEmail')
  return {
    legalName: input.text('legalName', { max: 160 }),
    preferredName: input.text('preferredName', { optional: true, max: 120 }) || null,
    workEmail: normalized || null,
    employeeNumber: input.text('employeeNumber', { optional: true, max: 40 }) || null,
    private: readPrivate(input),
  }
}

/** All five private fields; an absent or empty field clears it. */
export function readPrivate(input: Input): Record<PrivateField, string | null> {
  const values = Object.fromEntries(PRIVATE_FIELDS.map(field => [field, input.text(field, { optional: true, max: 400 }) || null])) as Record<PrivateField, string | null>
  insist(!values.date_of_birth || isDate(values.date_of_birth), 'invalid_date_of_birth')
  return values
}

export async function readTerms(env: Bindings, input: Input, base: Row | null, effectiveFrom: string, defaultReason = '', { exactFields = false } = {}): Promise<TermsInput> {
  const pick = (name: string, column: string) => (exactFields ? input.provided(name) : input.has(name)) ? input.text(name, { max: 100, optional: true }) || null : (base?.[column] ?? null)
  const terms: TermsInput = {
    effectiveFrom,
    jobTitle: input.has('jobTitle') ? input.text('jobTitle', { max: 120 }) : base?.job_title,
    departmentId: pick('departmentId', 'department_id'),
    locationId: pick('locationId', 'location_id'),
    managerPersonId: pick('managerPersonId', 'manager_person_id'),
    scheduleId: pick('scheduleId', 'schedule_id'),
    fte: input.provided('fte') ? readFte(input) : base?.fte ?? null,
    reason: input.text('reason', { max: 300, optional: !!defaultReason }) || defaultReason,
  }
  insist(terms.jobTitle, 'missing_jobTitle')
  if (terms.departmentId) insist(await one(env, 'SELECT 1 FROM wl_departments WHERE id = ?', terms.departmentId), 'department_not_found', 404)
  if (terms.locationId) insist(await one(env, 'SELECT 1 FROM wl_locations WHERE id = ?', terms.locationId), 'location_not_found', 404)
  if (terms.scheduleId) insist(await one(env, 'SELECT 1 FROM wl_schedules WHERE id = ?', terms.scheduleId), 'schedule_not_found', 404)
  if (terms.managerPersonId) insist(await one(env, 'SELECT 1 FROM wl_people WHERE id = ?', terms.managerPersonId), 'manager_not_found', 404)
  return terms
}

/** Fraction of full-time employment; a blank value explicitly records unknown. */
export function readFte(input: Input): number | null {
  const value = input.text('fte', { optional: true, max: 12 })
  insist(!value || /^(0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/.test(value), 'invalid_fte')
  return value ? Number(value) : null
}

/** Pay is read only when the request supplies it; setting pay needs pay.read. */
export function readPay(actor: Actor, input: Input, { approved = false, basis: inheritedBasis }: { approved?: boolean; basis?: PayInput['basis'] } = {}): PayInput | null {
  if (!input.has('payBasis') && !input.has('payAmount')) return null
  if (!approved) requirePermission(actor, 'pay.read')
  const basis = (input.has('payBasis') ? input.text('payBasis', { max: 10 }) : inheritedBasis ?? input.text('payBasis', { max: 10 })) as PayInput['basis']
  insist(['salary', 'hourly', 'unknown'].includes(basis), 'invalid_payBasis')
  const amount = input.text('payAmount', { optional: true, max: 20 })
  insist(!amount || /^\d{1,9}(\.\d{1,2})?$/.test(amount), 'invalid_payAmount')
  insist(basis === 'unknown' || amount, 'missing_payAmount')
  return { basis, amountCents: amount ? Math.round(Number(amount) * 100) : null }
}

export function personStatements(env: Bindings, id: string, person: PersonInput, origin: 'native' | 'import' = 'native', revision = newId()) {
  return [
    stmt(env, 'INSERT INTO wl_people (id, legal_name, preferred_name, work_email, employee_number, origin, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, person.legalName, person.preferredName, person.workEmail, person.employeeNumber, origin, revision, now(), now()),
    stmt(env, `INSERT INTO wl_person_private (person_id, ${PRIVATE_FIELDS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?)`, id, ...PRIVATE_FIELDS.map(field => person.private[field])),
  ]
}

export function termsStatements(env: Bindings, termId: string, periodId: string, terms: TermsInput, pay: PayInput, currency: string, recordedBy: string, origin: 'native' | 'import' = 'native') {
  return [
    stmt(env, 'INSERT INTO wl_terms (id, period_id, effective_from, job_title, department_id, location_id, manager_person_id, schedule_id, fte, reason, origin, recorded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', termId, periodId, terms.effectiveFrom, terms.jobTitle, terms.departmentId, terms.locationId, terms.managerPersonId, terms.scheduleId, terms.fte, terms.reason, origin, recordedBy, now()),
    stmt(env, 'INSERT INTO wl_term_pay (term_id, pay_basis, amount_cents, currency) VALUES (?, ?, ?, ?)', termId, pay.basis, pay.amountCents, currency),
  ]
}

async function uniqueIdentity(env: Bindings, person: PersonInput, exceptId = '') {
  for (const [value, column, code] of [[person.workEmail, 'work_email', 'work_email_taken'], [person.employeeNumber, 'employee_number', 'employee_number_taken']] as const) {
    if (!value) continue
    const existing = await one(env, `SELECT legal_name, preferred_name FROM wl_people WHERE ${column} = ? AND id <> ?`, value, exceptId)
    insist(!existing, code, 409, existing ? { name: displayName(existing) } : undefined)
  }
}

export async function createPersonStatements(env: Bindings, person: PersonInput) {
  await uniqueIdentity(env, person)
  const id = newId()
  return { id, statements: personStatements(env, id, person) }
}

export async function updatePerson(env: Bindings, actor: Actor, input: Input) {
  const id = input.text('person', { max: 100 }), revision = input.text('revision', { max: 100 })
  const existing = await one(env, 'SELECT * FROM wl_people WHERE id = ?', id)
  insist(existing, 'person_not_found', 404)
  const self = actor.personId === id
  const accessSnapshot=self ? (await one(env,'SELECT COALESCE(MAX(seq),0) AS seq FROM wl_audit'))!.seq : null
  const modes=self ? await selfWriteModes(env,actor) : null
  const writable=(field:SelfField)=>insist(!modes||modes[field]==='edit',modes?.[field]==='approval'?'hr_approval_required':'field_read_only',403)
  if(self&&input.provided('preferredName')&&input.text('preferredName',{optional:true})!==(existing.preferred_name??'')) writable('preferredName')
  insist(canAbout(actor, 'people.manage', id) || self, 'forbidden', 403)
  const manages = canAbout(actor, 'people.manage', id)
  // A scoped holder's authority over this person is rechecked inside the write (ROLE-002).
  const statements: D1PreparedStatement[] = [...(self || can(actor, 'people.manage') ? [] : await scopeFence(env, actor, id, 'people.manage', ...(PRIVATE_FIELDS.some(field => input.has(field)) || input.flag('private') ? ['people.private' as const] : []))), guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_people WHERE id = ? AND revision = ?)', id, revision)]
  if(self) statements.push(guard(env,'access_changed','(SELECT COALESCE(MAX(seq),0) FROM wl_audit)=?',accessSnapshot))
  const next = newId(), changed: string[] = []
  if (self && input.has('legalName') && input.text('legalName') !== existing.legal_name) writable('legalName')
  const legalOnly=self && input.has('legalName') && (!manages || ['preferredName','workEmail','employeeNumber'].every(field=>!input.provided(field)))
  if (legalOnly) {
    statements.push(stmt(env,'UPDATE wl_people SET legal_name=? WHERE id=?',input.text('legalName',{max:160}),id))
    changed.push('legalName')
  }
  if (manages && input.has('legalName') && !legalOnly) {
    const person = readPerson(input)
    await uniqueIdentity(env, person, id)
    statements.push(stmt(env, 'UPDATE wl_people SET legal_name = ?, preferred_name = ?, work_email = ?, employee_number = ? WHERE id = ?', person.legalName, person.preferredName, person.workEmail, person.employeeNumber, id))
    for (const [field,column] of [['legalName','legal_name'],['preferredName','preferred_name'],['workEmail','work_email'],['employeeNumber','employee_number']] as const) if(person[field]!==existing[column])changed.push(field)
  }
  if (self && input.provided('preferredName') && !input.has('legalName')) {
    statements.push(stmt(env, 'UPDATE wl_people SET preferred_name = ? WHERE id = ?', input.text('preferredName', { optional: true, max: 120 }) || null, id))
    changed.push('preferredName')
  }
  // Private contact details: the person themselves, or HR holding both people.manage and people.private.
  if (PRIVATE_FIELDS.some(field => input.has(field)) || input.flag('private')) {
    insist(self || (manages && canAbout(actor, 'people.private', id)), 'forbidden', 403)
    const values = readPrivate(input)
    if(self) {
      const previous=(await one(env,'SELECT * FROM wl_person_private WHERE person_id=?',id))!
      for(const field of PRIVATE_FIELDS) if(values[field]!==previous[field]) writable(field)
    }
    statements.push(stmt(env, `UPDATE wl_person_private SET ${PRIVATE_FIELDS.map(field => `${field} = ?`).join(', ')} WHERE person_id = ?`, ...PRIVATE_FIELDS.map(field => values[field]), id))
    const previous=await one(env,'SELECT * FROM wl_person_private WHERE person_id=?',id)
    for(const field of PRIVATE_FIELDS)if(values[field]!==previous?.[field])changed.push(field)
  }
  const customInput = customValuesInput(input)
  const hasCustom = input.has('customValues') || input.has('values') || input.list('customField').length > 0
  const customFieldKeys:string[]=[]
  if (can(actor, 'people.manage') || hasCustom) {
    const custom = await customValueStatements(env, actor, id, customInput, input.has('effectiveFrom') ? input.text('effectiveFrom') : actor.today, { requireAll: true })
    statements.push(...custom.guards, ...custom.statements)
    if (hasCustom) {
      changed.push('customFields')
      const supplied=Object.keys(customInput as Record<string,unknown>)
      customFieldKeys.push(...custom.definitions.filter(field=>supplied.includes(field.key)||supplied.includes(field.id)).map(field=>field.key))
    }
  }
  insist(changed.length, 'nothing_to_change')
  statements.push(stmt(env, 'UPDATE wl_people SET revision = ?, updated_at = ? WHERE id = ?', next, now(), id))
  await commit(env, statements, { actor: actor.id, action: 'person.update', subject: id, detail: { changed, ...(hasCustom ? { customFieldKeys, effectiveFrom: input.has('effectiveFrom') ? input.text('effectiveFrom') : actor.today } : {}) } })
  return { id, revision: next }
}

export async function startPeriodStatements(env: Bindings, actor: Actor, input: Input, personId: string, currency: string, {
  approved = false, endDate = null, workerClassification = null,
}: { approved?: boolean; endDate?: string | null; workerClassification?: 'w2' | '1099' | null } = {}) {
  const start = requireDate(input.text('startDate', { max: 10 }), 'invalid_startDate')
  const type = input.text('employmentType', { max: 20 })
  insist((EMPLOYMENT_TYPES as readonly string[]).includes(type), 'invalid_employmentType')
  const payrollId = input.text('payrollId', { optional: true, max: 60 }) || null
  const terms = await readTerms(env, input, null, start, 'Start of employment')
  const pay = readPay(actor, input, { approved }) ?? { basis: 'unknown' as const, amountCents: null }
  const periodId = newId(), termId = newId()
  insist(!endDate || endDate >= start, 'end_before_start')
  const organizationGuard = await managerChangeGuard(env, { period: { id: periodId, personId, startDate: start, endDate }, term: { id: termId, effectiveFrom: start, managerPersonId: terms.managerPersonId } })
  return {
    periodId, termId, start, type, terms, pay,
    statements: [
      organizationGuard,
      // Periods never overlap: a rehire starts only after the previous period has ended.
      guard(env, 'period_overlap', 'NOT EXISTS(SELECT 1 FROM wl_periods WHERE person_id = ? AND (end_date IS NULL OR end_date >= ?) AND (? IS NULL OR start_date <= ?))', personId, start, endDate, endDate),
      stmt(env, 'INSERT INTO wl_periods (id, person_id, start_date, end_date, employment_type, payroll_id, revision, created_at, worker_classification) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', periodId, personId, start, endDate, type, payrollId, newId(), now(), workerClassification),
      ...termsStatements(env, termId, periodId, terms, pay, currency, actor.id),
    ],
  }
}

/** Terms in force on a date for a period (null before the period's first version). */
export async function termsOn(env: Bindings, periodId: string, date: string) {
  return await one(env, "SELECT * FROM wl_terms WHERE period_id = ? AND status = 'active' AND effective_from <= ? ORDER BY effective_from DESC LIMIT 1", periodId, date)
}

/** Prepares a new terms version effective from a date; fields not supplied carry over from the version in force then. */
export async function prepareTerms(env: Bindings, actor: Actor, input: Input, { approved = false, exactFields = false } = {}) {
  if (!approved) requirePermission(actor, 'people.manage')
  const periodId = input.text('period', { max: 100 })
  const period = await one(env, 'SELECT * FROM wl_periods WHERE id = ?', periodId)
  insist(period, 'period_not_found', 404)
  insist(actor.personId !== period.person_id, 'own_terms', 403)
  const effective = requireDate(input.text('effectiveFrom', { max: 10 }), 'invalid_effectiveFrom')
  insist(effective >= period.start_date, 'effective_before_start')
  insist(effective !== period.start_date, 'initial_terms_fixed', 409, { startDate: period.start_date })
  insist(!period.end_date || effective <= period.end_date, 'effective_after_end')
  const base = (await termsOn(env, periodId, effective))!
  const terms = await readTerms(env, input, base, effective, '', { exactFields })
  const previousPay = (await one<{ pay_basis: PayInput['basis']; amount_cents: number | null; currency: string }>(env, 'SELECT pay_basis, amount_cents, currency FROM wl_term_pay WHERE term_id = ?', base.id))!
  const pay = readPay(actor, input, { approved, basis: previousPay.pay_basis })
  const currency = pay ? (await one<{ currency: string }>(env, 'SELECT currency FROM wl_employer'))!.currency : previousPay.currency
  const termId = newId()
  const organizationGuard = await managerChangeGuard(env, { period: { id: periodId, personId: period.person_id, startDate: period.start_date, endDate: period.end_date }, term: { id: termId, effectiveFrom: effective, managerPersonId: terms.managerPersonId } })
  // Batch publishers run every source guard before the first write.
  const guards = [
    organizationGuard,
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_periods WHERE id = ? AND revision = ?)', periodId, period.revision),
    guard(env, 'stale', "NOT EXISTS(SELECT 1 FROM wl_terms WHERE period_id = ? AND effective_from = ? AND status = 'active')", periodId, effective),
  ]
  return {
    period, base, terms, termId, effective, guards,
    statements: [
      ...guards,
      ...termsStatements(env, termId, periodId, terms, pay ?? { basis: previousPay.pay_basis, amountCents: previousPay.amount_cents }, currency, actor.id),
      stmt(env, 'UPDATE wl_periods SET revision = ? WHERE id = ?', newId(), periodId),
    ],
    audit: { actor: actor.id, action: 'terms.schedule', subject: termId, detail: { period: periodId, effectiveFrom: effective, payChanged: !!pay } },
  }
}

export async function cancelTerms(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'people.manage')
  const id = input.text('terms', { max: 100 })
  const row = await one(env, 'SELECT t.*, p.start_date, p.end_date, p.person_id FROM wl_terms t JOIN wl_periods p ON p.id = t.period_id WHERE t.id = ?', id)
  insist(row, 'terms_not_found', 404)
  insist(row.status === 'active', 'already_cancelled', 409)
  insist(row.effective_from !== row.start_date, 'initial_terms_fixed', 409)
  const organizationGuard = await managerChangeGuard(env, { period: { id: row.period_id, personId: row.person_id, startDate: row.start_date, endDate: row.end_date }, cancelTermId: id })
  await commit(env, [
    organizationGuard,
    guard(env, 'already_handed_off', "NOT EXISTS(SELECT 1 FROM wl_payroll_items WHERE source_kind = 'terms' AND source_id = ?)", id),
    stmt(env, "UPDATE wl_terms SET status = 'cancelled', cancelled_by = ?, cancelled_at = ? WHERE id = ? AND status = 'active'", actor.id, now(), id),
    stmt(env, 'UPDATE wl_periods SET revision = ? WHERE id = ?', newId(), row.period_id),
  ], { actor: actor.id, action: 'terms.cancel', subject: id, detail: { reason: input.text('reason', { optional: true, max: 300 }) } })
  return { id, status: 'cancelled' }
}

export async function setPayrollId(env: Bindings, actor: Actor, input: Input) {
  insist(can(actor, 'people.manage') || can(actor, 'payroll.handoff'), 'forbidden', 403)
  const periodId = input.text('period', { max: 100 }), payrollId = input.text('payrollId', { max: 60 })
  insist(await one(env, 'SELECT 1 FROM wl_periods WHERE id = ?', periodId), 'period_not_found', 404)
  await commit(env, [stmt(env, 'UPDATE wl_periods SET payroll_id = ?, revision = ? WHERE id = ?', payrollId, newId(), periodId)], { actor: actor.id, action: 'period.payroll', subject: periodId, detail: { payrollId } })
  return { id: periodId, payrollId }
}

export const WORKER_CLASSIFICATIONS = [
  { value: 'w2', label: 'W-2 employee' },
  { value: '1099', label: '1099 contractor' },
  { value: 'unclassified', label: 'Unclassified' },
] as const

/** HR records a classification for the whole period, independently of its employment type. */
export async function setWorkerClassification(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'people.manage')
  input.only(['period', 'revision', 'classification', 'returnTo'])
  const period = input.text('period', { max: 100 })
  const revision = input.text('revision', { max: 100 })
  const classification = input.text('classification', { max: 20 })
  insist(WORKER_CLASSIFICATIONS.some(choice => choice.value === classification), 'invalid_classification')
  insist(await one(env, 'SELECT 1 FROM wl_periods WHERE id = ?', period), 'period_not_found', 404)
  const value = classification === 'unclassified' ? null : classification
  const nextRevision = newId()
  await commit(env, [
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_periods WHERE id = ? AND revision = ?)', period, revision),
    stmt(env, 'UPDATE wl_periods SET worker_classification = ?, revision = ? WHERE id = ?', value, nextRevision, period),
  ], { actor: actor.id, action: 'period.classification', subject: period, detail: { classification: value } })
  return { id: period, classification: value, revision: nextRevision }
}

export function displayName(row: Row): string {
  const legal = String(row.legal_name ?? '').trim(), preferred = String(row.preferred_name ?? '').trim()
  if (!preferred) return legal
  const suffix = legal.split(/\s+/).slice(1).join(' ')
  return !/\s/.test(preferred) && suffix ? `${preferred} ${suffix}` : preferred
}

export async function personNames(env: Bindings): Promise<Map<string, string>> {
  return new Map((await all<{ id: string; legal_name: string; preferred_name: string | null }>(env, 'SELECT id, legal_name, preferred_name FROM wl_people')).map(row => [row.id, displayName(row)]))
}

/** The current (or first upcoming) terms of every live period, keyed by person. */
export async function currentTerms(env: Bindings, date: string): Promise<Map<string, Row>> {
  return new Map((await all(env, CURRENT_TERMS, date)).map(row => [row.person_id, row]))
}

export function statusOf(period: Row | null | undefined, date: string): 'active' | 'upcoming' | 'former' | 'none' {
  if (!period) return 'none'
  if (period.start_date > date) return 'upcoming'
  if (period.end_date && period.end_date < date) return 'former'
  return 'active'
}
