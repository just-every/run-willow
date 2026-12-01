import type { Bindings } from '../../auth.server'
import { managesBenefits } from '../access'
import type { Actor } from '../actor'
import { all } from '../core'
import type { WorkSource } from '../work-sources'
import { BENEFITS_PATH, isHire } from './enrollment'

export async function benefitWork(env: Bindings, date: string): Promise<WorkSource[]> {
  const offers = await all<{ id: string; person_id: string; period_id: string; deadline: string; offered_by: string }>(env,
    `SELECT b.id,e.person_id,b.period_id,b.deadline,b.offered_by
     FROM wl_benefit_offers b JOIN wl_periods e ON e.id=b.period_id
     WHERE b.choice IS NULL AND (e.end_date IS NULL OR e.end_date>=?)`, date)
  return offers.flatMap(row => {
    const employee = (actor: Actor) => isHire(actor, row.person_id)
    const hr = (actor: Actor) => managesBenefits(actor) && !employee(actor)
    const source = {
      path: `${BENEFITS_PATH}#enrollment-${row.id}`, due: row.deadline, personId: row.person_id,
      progress: 'Awaiting enrollment', fixedSchedule: true,
    }
    return [
      { ...source, key: `benefit-enrollment:${row.id}`, kind: 'benefit-enrollment',
        title: 'Complete benefits enrollment', next: 'Elect or waive the offered plan', visible: employee, responsible: employee,
        recipientPeriod: row.period_id },
      { ...source, key: `benefit-enrollment-hr:${row.id}`, kind: 'benefit-enrollment-hr',
        title: 'Follow up on missing benefits enrollment', next: 'Check whether the hire needs help submitting a choice',
        visible: hr, responsible: hr, preferred: row.offered_by },
    ]
  })
}
