import type { Bindings } from '../../auth.server'
import { managesBenefits } from '../access'
import { requirePermission, type Actor } from '../actor'
import { all, auditRead, commit, guard, insist, newId, now, one, stmt } from '../core'
import { requireDate } from '../dates'
import type { Input } from '../input'
import { displayName } from '../people'

export const BENEFITS_PATH = '/app/benefits'
export const isHire = (actor: Actor, person: string) => actor.personId === person

const CURRENT_PERIOD = '(e.end_date IS NULL OR e.end_date >= ?)'
const NOT_ERASED = 'NOT EXISTS(SELECT 1 FROM wl_erasure_requests r WHERE r.person_id=e.person_id AND r.receipt_id IS NOT NULL)'
const JOINER_PERIOD = "EXISTS(SELECT 1 FROM wl_cases c WHERE c.period_id=e.id AND c.kind='joiner')"

interface Offer {
  id: string
  person_id: string
  period_id: string
  plan: string
  deadline: string
  end_date: string | null
  start_date: string
  choice: 'elect' | 'waive' | null
  responded_at: number | null
  confirmed_at: number | null
  coverage_start: string | null
  carrier_reference: string | null
}

type EnrollmentStatus = 'confirmed' | 'pending_confirmation' | 'waived' | 'closed' | 'overdue' | 'awaiting_election'

const OFFER_COLUMNS = `b.id,b.period_id,b.plan,b.deadline,b.choice,b.responded_at,b.confirmed_at,
  b.coverage_start,b.carrier_reference,e.person_id,e.start_date,e.end_date`
const OFFER_FROM = 'FROM wl_benefit_offers b JOIN wl_periods e ON e.id=b.period_id'

export async function benefitEnrollments(env: Bindings, actor: Actor) {
  const mayManage = managesBenefits(actor)
  const offers = await all<Offer & { legal_name: string; preferred_name: string | null }>(env,
    `SELECT ${OFFER_COLUMNS},p.legal_name,p.preferred_name ${OFFER_FROM}
    JOIN wl_people p ON p.id=e.person_id WHERE (?=1 OR e.person_id=?) AND ${NOT_ERASED}
    ORDER BY b.deadline,b.id`, Number(mayManage), actor.personId)
  const eligible = mayManage ? await all<{ id: string; start_date: string; legal_name: string; preferred_name: string | null }>(env,
    `SELECT e.id,e.start_date,p.legal_name,p.preferred_name FROM wl_periods e JOIN wl_people p ON p.id=e.person_id
     WHERE e.person_id IS NOT ? AND ${CURRENT_PERIOD} AND ${JOINER_PERIOD} AND ${NOT_ERASED}
       AND NOT EXISTS(SELECT 1 FROM wl_benefit_offers b WHERE b.period_id=e.id)
     ORDER BY p.legal_name,e.start_date`, actor.personId, actor.today) : []
  if (offers.length) await auditRead(env, actor.id, 'benefits.read', 'benefits')
  return {
    mayManage,
    eligible: eligible.map(row => ({ period: row.id, name: displayName(row), startDate: row.start_date })),
    offers: offers.map(row => {
      const self = isHire(actor, row.person_id)
      const open = row.end_date === null || row.end_date >= actor.today
      const status: EnrollmentStatus = row.confirmed_at !== null ? 'confirmed' : row.choice === 'elect' ? 'pending_confirmation'
        : row.choice === 'waive' ? 'waived' : !open ? 'closed' : row.deadline < actor.today ? 'overdue' : 'awaiting_election'
      return {
        id: row.id, name: displayName(row), plan: row.plan, deadline: row.deadline, status, respondedAt: row.responded_at,
        confirmation: row.confirmed_at === null ? null : {
          recordedAt: row.confirmed_at, coverageStart: row.coverage_start!,
          ...(mayManage && !self ? { reference: row.carrier_reference } : {}),
        },
        mayRespond: self && open && row.choice === null,
        mayConfirm: mayManage && !self && status === 'pending_confirmation',
      }
    }),
  }
}

// Match Willow's native account binding and recheck the current HR grant or person
// link inside the write. A concurrent revocation cannot authorize a stale form.
function enrollmentAuthority(env: Bindings, actor: Actor, person: string, hr: boolean) {
  const permission = hr
    ? "(o.role='owner' OR EXISTS(SELECT 1 FROM wl_effective_permissions g WHERE g.member_id=m.id AND g.permission='people.manage')) AND m.person_id IS NOT ?"
    : 'm.person_id=?'
  return guard(env, 'access_changed', `EXISTS(
    SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
    JOIN wl_members m ON m.id=? LEFT JOIN wl_agent_people b ON b.member_id=m.id
    WHERE s.id=? AND (b.operator_id=o.id OR (b.operator_id IS NULL AND m.email=lower(o.email)))
      AND m.status='active' AND o.status='active' AND s.revoked_at IS NULL
      AND s.operator_version=o.version AND s.expires_at>? AND ${permission}
  )`, actor.id, actor.sessionId, now(), person)
}

function openPeriodGuard(env: Bindings, actor: Actor, period: string, person: string) {
  return guard(env, 'benefit_period_closed', `EXISTS(SELECT 1 FROM wl_periods e
    WHERE e.id=? AND e.person_id=? AND ${CURRENT_PERIOD} AND ${NOT_ERASED})`, period, person, actor.today)
}

export async function offerBenefit(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'people.manage')
  input.only(['returnTo', 'period', 'plan', 'deadline'])
  const period = input.text('period')
  const plan = input.text('plan', { max: 160 })
  const deadline = requireDate(input.text('deadline'), 'invalid_deadline')
  const hire = await one<{ person_id: string; end_date: string | null }>(env,
    `SELECT e.person_id,e.end_date FROM wl_periods e WHERE e.id=? AND ${CURRENT_PERIOD} AND ${JOINER_PERIOD} AND ${NOT_ERASED}`,
    period, actor.today)
  insist(hire, 'not_found', 404)
  insist(!isHire(actor, hire.person_id), 'forbidden', 403)
  insist(!hire.end_date || deadline <= hire.end_date, 'invalid_deadline')
  const id = newId()
  await commit(env, [
    enrollmentAuthority(env, actor, hire.person_id, true),
    openPeriodGuard(env, actor, period, hire.person_id),
    guard(env, 'benefit_period_changed', `EXISTS(SELECT 1 FROM wl_periods e
      WHERE e.id=? AND (e.end_date IS NULL OR e.end_date >= ?) AND ${JOINER_PERIOD})`, period, deadline),
    guard(env, 'benefit_already_offered', 'NOT EXISTS(SELECT 1 FROM wl_benefit_offers WHERE period_id=?)', period),
    stmt(env, 'INSERT INTO wl_benefit_offers(id,period_id,plan,deadline,offered_by,offered_at) VALUES(?,?,?,?,?,?)',
      id, period, plan, deadline, actor.id, now()),
  ], { actor: actor.id, action: 'benefits.offer', subject: id })
  return { id }
}

export async function respondToBenefit(env: Bindings, actor: Actor, input: Input) {
  input.only(['returnTo', 'offer', 'choice'])
  const id = input.text('offer')
  const row = await one<Offer>(env, `SELECT ${OFFER_COLUMNS} ${OFFER_FROM}
    WHERE b.id=? AND e.person_id=? AND ${NOT_ERASED}`, id, actor.personId)
  insist(row, 'not_found', 404)
  const choice = input.text('choice')
  insist(choice === 'elect' || choice === 'waive', 'invalid_choice')
  // Late elections still resolve overdue enrollment work.
  await commit(env, [
    enrollmentAuthority(env, actor, row.person_id, false),
    openPeriodGuard(env, actor, row.period_id, row.person_id),
    guard(env, 'benefit_already_answered', 'EXISTS(SELECT 1 FROM wl_benefit_offers WHERE id=? AND choice IS NULL)', id),
    stmt(env, 'UPDATE wl_benefit_offers SET choice=?,responded_at=? WHERE id=?', choice, now(), id),
  ], { actor: actor.id, action: 'benefits.respond', subject: id })
  return { id }
}

export async function confirmBenefitCoverage(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'people.manage')
  input.only(['returnTo', 'offer', 'reference', 'coverageStart'])
  const id = input.text('offer')
  const row = await one<Offer>(env, `SELECT ${OFFER_COLUMNS} ${OFFER_FROM} WHERE b.id=? AND ${NOT_ERASED}`, id)
  insist(row, 'not_found', 404)
  insist(!isHire(actor, row.person_id), 'forbidden', 403)
  const reference = input.text('reference', { max: 200 })
  const coverageStart = requireDate(input.text('coverageStart'), 'invalid_coverageStart')
  insist(coverageStart >= row.start_date && (!row.end_date || coverageStart <= row.end_date), 'invalid_coverageStart')
  await commit(env, [
    enrollmentAuthority(env, actor, row.person_id, true),
    // Carrier evidence can arrive after departure. It must describe coverage within the original period.
    guard(env, 'benefit_period_changed', `EXISTS(SELECT 1 FROM wl_periods e
      WHERE e.id=? AND e.person_id=? AND e.start_date<=? AND (e.end_date IS NULL OR e.end_date>=?)
        AND ${NOT_ERASED})`, row.period_id, row.person_id, coverageStart, coverageStart),
    guard(env, 'benefit_not_pending', "EXISTS(SELECT 1 FROM wl_benefit_offers WHERE id=? AND choice='elect' AND confirmed_at IS NULL)", id),
    stmt(env, 'UPDATE wl_benefit_offers SET carrier_reference=?,coverage_start=?,confirmed_by=?,confirmed_at=? WHERE id=?',
      reference, coverageStart, actor.id, now(), id),
  ], { actor: actor.id, action: 'benefits.confirm', subject: id })
  return { id }
}
