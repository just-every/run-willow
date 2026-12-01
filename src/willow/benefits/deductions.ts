import type { Bindings } from '../../auth.server'
import { requirePermission, type Actor, type Permission } from '../actor'
import { all, commit, guard, insist, newId, now, one, sha256Hex, stmt } from '../core'
import { daysBetween, requireDate } from '../dates'
import { requireEmployer } from '../employer'
import type { Input } from '../input'
import { displayName } from '../people'

type Rule = { id: string; person_id: string; code: string; effective_from: string; amount_cents: number; currency: string }
type Person = { id: string; legal_name: string; preferred_name: string | null }

// The review stays open when there is no observation or its latest amount differs.
export const latestDeductionAmount = `(SELECT o.amount_cents FROM wl_benefit_deduction_observations o
  WHERE o.review_id = r.id ORDER BY o.position DESC LIMIT 1)`

const eligiblePerson = `EXISTS (SELECT 1 FROM wl_periods e WHERE e.person_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM wl_erasure_requests r WHERE r.person_id = p.id AND r.receipt_id IS NOT NULL)`

export async function deductionPeople(env: Bindings) {
  const rows = await all<Person>(env, `SELECT p.id, p.legal_name, p.preferred_name FROM wl_people p
    WHERE ${eligiblePerson} ORDER BY COALESCE(p.preferred_name, p.legal_name), p.id`)
  return rows.map(row => ({ id: row.id, name: displayName(row) }))
}

export async function deductionRules(env: Bindings) {
  const rows = await all<Rule & Person>(env, `SELECT r.*, p.legal_name, p.preferred_name
    FROM wl_benefit_deduction_rules r JOIN wl_people p ON p.id = r.person_id
    ORDER BY COALESCE(p.preferred_name, p.legal_name), p.id, r.code, r.effective_from DESC`)
  return rows.map(rule => ({
    id: rule.id, person: rule.person_id, name: displayName(rule), code: rule.code,
    effectiveFrom: rule.effective_from, amountCents: rule.amount_cents, currency: rule.currency,
  }))
}

export function deductionCents(input: Input, name: string, signed = false) {
  const value = input.text(name, { max: 13 })
  const amount = /^-?\d{1,9}(\.\d{1,2})?$/
  insist(amount.test(value) && (signed || !value.startsWith('-')), 'invalid_deduction_amount')
  return Math.round(Number(value) * 100)
}

/** Use current employer-wide grants and the live session inside the write batch. */
export function deductionAuthority(env: Bindings, actor: Actor, ...permissions: Permission[]) {
  return guard(env, 'stale', `EXISTS (
    SELECT 1 FROM wl_members m LEFT JOIN wl_agent_people b ON b.member_id = m.id
    JOIN oa_sessions s ON s.id = ? JOIN oa_operators o ON o.id = s.operator_id
    WHERE m.id = ? AND m.status = 'active' AND o.status = 'active'
      AND (b.operator_id = o.id OR (b.operator_id IS NULL AND m.email = lower(o.email)))
      AND s.revoked_at IS NULL AND s.operator_version = o.version AND s.expires_at > ?
      AND (o.role = 'owner' OR NOT EXISTS (
        SELECT 1 FROM json_each(?) required WHERE NOT EXISTS (
          SELECT 1 FROM wl_effective_permissions ep WHERE ep.member_id = m.id AND ep.permission = required.value
        )
      ))
  )`, actor.sessionId, actor.id, now(), JSON.stringify(permissions))
}

export async function approveDeductionRule(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'people.manage')
  input.only(['person', 'code', 'effectiveFrom', 'amount', 'returnTo'])
  const person = input.text('person', { max: 64 })
  const enteredCode = input.text('code', { max: 40 })
  insist(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(enteredCode), 'invalid_deduction_code')
  const code = enteredCode.toUpperCase()
  const effectiveFrom = requireDate(input.text('effectiveFrom', { max: 10 }), 'invalid_dates')
  const amountCents = deductionCents(input, 'amount')
  const { currency } = await requireEmployer(env)
  const personExists = `SELECT 1 FROM wl_people p WHERE p.id = ? AND ${eligiblePerson}`
  insist(await one(env, personExists, person), 'not_found', 404)
  const sameDate = 'SELECT 1 FROM wl_benefit_deduction_rules WHERE person_id = ? AND code = ? AND effective_from = ?'
  insist(!await one(env, sameDate, person, code, effectiveFrom), 'deduction_date_taken', 409)
  const id = newId()
  await commit(env, [
    deductionAuthority(env, actor, 'people.manage'),
    guard(env, 'stale', `EXISTS (${personExists})`, person),
    guard(env, 'stale', 'EXISTS (SELECT 1 FROM wl_employer WHERE singleton = 1 AND currency = ?)', currency),
    guard(env, 'stale', `NOT EXISTS (${sameDate})`, person, code, effectiveFrom),
    stmt(env, `INSERT INTO wl_benefit_deduction_rules
      (id, person_id, code, effective_from, amount_cents, currency, approved_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id, person, code, effectiveFrom, amountCents, currency, now()),
  ], { actor: actor.id, action: 'benefits.deduction.approve', subject: id, detail: { person } })
  return { id, person, code, effectiveFrom, amountCents, currency }
}

// Include the rule already in force at the start, followed by changes inside the period.
const periodRules = `WITH selection(person, code, start, end) AS (VALUES (?, ?, ?, ?))
  SELECT r.* FROM wl_benefit_deduction_rules r, selection s
  WHERE r.person_id = s.person AND r.code = s.code AND r.effective_from <= s.end
    AND r.effective_from >= COALESCE((
      SELECT MAX(previous.effective_from) FROM wl_benefit_deduction_rules previous
      WHERE previous.person_id = s.person AND previous.code = s.code AND previous.effective_from <= s.start
    ), s.start)
  ORDER BY r.effective_from`

export async function expectedDeduction(env: Bindings, ruleId: string, periodStart: string, periodEnd: string) {
  requireDate(periodStart, 'invalid_dates')
  requireDate(periodEnd, 'invalid_dates')
  insist(periodStart <= periodEnd, 'invalid_dates')
  const rule = await one<Rule & Person>(env, `SELECT r.*, p.legal_name, p.preferred_name FROM wl_benefit_deduction_rules r
    JOIN wl_people p ON p.id = r.person_id WHERE r.id = ?`, ruleId)
  insist(rule, 'not_found', 404)
  const parameters = [rule.person_id, rule.code, periodStart, periodEnd]
  const rules = await all<Rule>(env, periodRules, ...parameters)
  insist(rules.length, 'no_deduction_rules_for_period', 409)
  const currency = rules[0].currency
  insist(rules.every(row => row.currency === currency), 'deduction_currency_changed', 409)
  const days = daysBetween(periodStart, periodEnd) + 1
  const segments = rules.map((row, index) => {
    const from = row.effective_from < periodStart ? periodStart : row.effective_from
    const next = rules[index + 1]
    return { from, days: next ? daysBetween(from, next.effective_from) : daysBetween(from, periodEnd) + 1, amountCents: row.amount_cents }
  })
  // Days before the first rule contribute zero. Round the total once to cents.
  const weighted = segments.reduce((sum, segment) => sum + BigInt(segment.amountCents) * BigInt(segment.days), 0n)
  const expectedCents = Number((weighted + BigInt(Math.floor(days / 2))) / BigInt(days))
  const version = JSON.stringify(rules.map(row => row.id))
  const fingerprint = await sha256Hex(JSON.stringify([...parameters, version]))
  return {
    preview: { rule: ruleId, person: rule.person_id, name: displayName(rule), code: rule.code, periodStart, periodEnd, days, segments, expectedCents, currency, fingerprint },
    sourceFence: guard(env, 'stale', `(SELECT json_group_array(id) FROM (${periodRules})) = ?`, ...parameters, version),
  }
}
