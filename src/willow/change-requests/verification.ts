import type { Bindings } from '../../auth.server'
import { all, one } from '../core'

interface VerificationRow {
  id: string
  person_id: string
  effective_from: string
  expected_title: string | null
  original_title: string
  observed_title: string | null
  expected_location: string | null
  original_location: string | null
  observed_location: string | null
}

// Use the employee's terms in force on the approved date. This includes a new
// period opened by an employment-type change and excludes cancelled versions.
const EFFECTIVE_TERMS = `
  WITH approved AS (
    SELECT id, person_id, json_extract(plan_json, '$.effectiveFrom') AS effective_from,
      json_extract(plan_json, '$.fields.jobTitle') AS expected_title,
      json_extract(plan_json, '$.fields.locationId') AS expected_location,
      json_extract(base_json, '$.termId') AS original_term
    FROM wl_change_requests WHERE status = 'approved'
  )
  SELECT r.id, r.person_id, r.effective_from, r.expected_title, r.expected_location,
    original.job_title AS original_title, original.location_id AS original_location,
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
  WHERE (r.expected_title IS NOT NULL OR r.expected_location IS NOT NULL)`

type CheckedField = { field: 'jobTitle' | 'locationId'; expected: string; observed: string | null }

function comparison(row: VerificationRow, today: string) {
  const fields: CheckedField[] = []
  if (row.expected_title !== null && row.expected_title !== row.original_title) {
    fields.push({ field: 'jobTitle', expected: row.expected_title, observed: row.observed_title })
  }
  if (row.expected_location !== null && row.expected_location !== row.original_location) {
    fields.push({ field: 'locationId', expected: row.expected_location, observed: row.observed_location })
  }
  if (!fields.length) return null
  const status = fields.some(field => field.expected !== field.observed) ? 'needs_hr_attention'
    : row.effective_from > today ? 'scheduled' : 'verified'
  return { status, fields } as const
}

export async function verifyApprovedChange(env: Bindings, id: string, today: string) {
  const row = await one<VerificationRow>(env, `${EFFECTIVE_TERMS} AND r.id = ?`, id)
  return row && comparison(row, today)
}

export async function approvedChangeDiscrepancies(env: Bindings, today: string) {
  const rows = await all<VerificationRow>(env, EFFECTIVE_TERMS)
  return rows.filter(row => comparison(row, today)?.status === 'needs_hr_attention')
}
