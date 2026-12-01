import type { Bindings } from '../../auth.server'
import { all, one } from '../core'

interface Discrepancy {
  id: string
  person_id: string
  effective_from: string
}

interface VerificationRow {
  effective_from: string
  expected_title: string | null
  observed_title: string | null
  expected_location: string | null
  observed_location: string | null
  differs: number
}

// Use the employee's terms in force on the approved date. This includes a new
// period opened by an employment-type change and excludes cancelled versions.
const EFFECTIVE_COMPARISON = `
  WITH approved AS (
    SELECT id, person_id, json_extract(plan_json, '$.effectiveFrom') AS effective_from,
      json_extract(plan_json, '$.fields.jobTitle') AS expected_title,
      json_extract(plan_json, '$.fields.locationId') AS expected_location,
      json_extract(base_json, '$.termId') AS original_term
    FROM wl_change_requests WHERE status = 'approved'
  ), checked AS (
    SELECT r.id, r.person_id, r.effective_from,
      CASE WHEN r.expected_title IS NOT original.job_title THEN r.expected_title END AS expected_title,
      CASE WHEN r.expected_location IS NOT original.location_id THEN r.expected_location END AS expected_location,
      observed.job_title AS observed_title, observed.location_id AS observed_location
    FROM approved r
    JOIN wl_terms original ON original.id = r.original_term
    LEFT JOIN wl_terms observed ON observed.id = (
      SELECT t.id FROM wl_periods p JOIN wl_terms t ON t.period_id = p.id
      WHERE p.person_id = r.person_id AND p.start_date <= r.effective_from
        AND (p.end_date IS NULL OR p.end_date >= r.effective_from)
        AND t.status = 'active' AND t.effective_from <= r.effective_from
      ORDER BY t.effective_from DESC LIMIT 1
    )
    WHERE r.expected_title IS NOT NULL OR r.expected_location IS NOT NULL
  ), compared AS (
    SELECT *,
      ((expected_title IS NOT NULL AND expected_title IS NOT observed_title)
       OR (expected_location IS NOT NULL AND expected_location IS NOT observed_location)) AS differs
    FROM checked
  )
`

type CheckedField = { field: 'jobTitle' | 'locationId'; expected: string; observed: string | null }

export async function verifyApprovedChange(env: Bindings, id: string, today: string) {
  const row = await one<VerificationRow>(env, `${EFFECTIVE_COMPARISON}
    SELECT effective_from, expected_title, observed_title, expected_location, observed_location, differs
    FROM compared WHERE id = ?`, id)
  if (!row) return null
  const fields: CheckedField[] = []
  if (row.expected_title !== null) {
    fields.push({ field: 'jobTitle', expected: row.expected_title, observed: row.observed_title })
  }
  if (row.expected_location !== null) {
    fields.push({ field: 'locationId', expected: row.expected_location, observed: row.observed_location })
  }
  if (!fields.length) return null
  const status = row.differs ? 'needs_hr_attention'
    : row.effective_from > today ? 'scheduled' : 'verified'
  return { status, fields } as const
}

export async function approvedChangeDiscrepancies(env: Bindings) {
  return await all<Discrepancy>(env, `${EFFECTIVE_COMPARISON}
    SELECT id, person_id, effective_from FROM compared WHERE differs`)
}
