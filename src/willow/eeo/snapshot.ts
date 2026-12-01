// Frozen EEO-1 reads include rows moved to DATA-002 custody. This is a narrow
// compliance projection: no original identity, period id or free-text job title
// leaves custody. Ordinary reports never use these readers.
import type { Bindings } from '../../auth.server'
import { all, one } from '../core'

export interface SnapshotRow {
  category: string | null; location_id: string | null; race_value: string | null; sex_value: string | null; flags_json: string
}
interface SnapshotPerson extends SnapshotRow {
  person_id: string | null; name: string; title: string | null; employment_type: string; worker_classification: 'w2' | null; race_source: string | null; sex_source: string | null
}

interface SnapshotPeriod {
  id: string; person_id: string; start_date: string; end_date: string | null; employment_type: string
  worker_classification: 'w2' | '1099' | null; in_period: number
}

/** Pick one period per person within the selected entity. Prefer overlapping non-contractor periods. */
export function snapshotPeriods(env: Bindings, from: string, to: string, entity: string | null) {
  return all<SnapshotPeriod>(env, `WITH scoped AS (
    SELECT p.id, p.person_id, p.start_date, p.end_date, p.employment_type, p.worker_classification,
      p.start_date <= ?1 AND (p.end_date IS NULL OR p.end_date >= ?2) AS in_period
    FROM wl_periods p LEFT JOIN wl_period_entities e ON e.period_id = p.id
    WHERE ?3 IS NULL OR e.entity_id = ?3
  ), ranked AS (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY person_id ORDER BY in_period DESC,
      CASE WHEN worker_classification = '1099' THEN 1 ELSE 0 END, start_date DESC, id DESC) AS priority
    FROM scoped
  ) SELECT id, person_id, start_date, end_date, employment_type, worker_classification, in_period FROM ranked WHERE priority = 1`, to, from, entity)
}

/** Warn of incomplete setup without exposing the people missing an assignment. */
export function hasUnassignedWorkers(env: Bindings, from: string, to: string) {
  return one(env, `SELECT 1 FROM wl_periods p
    WHERE p.start_date <= ? AND (p.end_date IS NULL OR p.end_date >= ?)
      AND p.worker_classification IS NOT '1099'
      AND NOT EXISTS (SELECT 1 FROM wl_period_entities e WHERE e.period_id = p.id)
    LIMIT 1`, to, from)
}

const COUNTS = ['category', 'location_id', 'race_value', 'sex_value', 'flags_json'] as const
const SOURCES = ['employment_type', 'worker_classification', 'race_source', 'sex_source'] as const
const kept = (columns: readonly string[]) => columns.map(column => `json_extract(r.row_json, '$.${column}') AS ${column}`).join(', ')
const roster = `FROM wl_retained_records r JOIN wl_erasure_receipts e ON e.id = r.erasure_id
  WHERE r.table_name = 'wl_eeo_run_rows' AND json_extract(r.row_json, '$.run_id') = ?1`

export async function snapshotRows(env: Bindings, run: string) {
  return await all<SnapshotRow>(env, `SELECT ${COUNTS.join(', ')} FROM wl_eeo_run_rows WHERE run_id = ?1
    UNION ALL SELECT ${kept(COUNTS)} ${roster}`, run)
}

export async function snapshotPeople(env: Bindings, run: string) {
  return await all<SnapshotPerson>(env, `SELECT r.person_id, p.legal_name AS name, r.title, ${[...COUNTS, ...SOURCES].map(column => `r.${column}`).join(', ')}
    FROM wl_eeo_run_rows r JOIN wl_people p ON p.id = r.person_id WHERE r.run_id = ?1
    UNION ALL SELECT NULL AS person_id, e.label AS name, NULL AS title, ${kept([...COUNTS, ...SOURCES])} ${roster}
    ORDER BY name`, run)
}

export async function snapshotExcluded(env: Bindings, run: string) {
  return await all<{ person_id: string | null; name: string; reason: 'outside_period' | 'contractor_1099' }>(env, `SELECT r.person_id, p.legal_name AS name, r.reason
    FROM wl_eeo_run_excluded r JOIN wl_people p ON p.id = r.person_id WHERE r.run_id = ?1
    UNION ALL SELECT NULL AS person_id, e.label AS name, json_extract(r.row_json, '$.reason') AS reason
    FROM wl_retained_records r JOIN wl_erasure_receipts e ON e.id = r.erasure_id
    WHERE r.table_name = 'wl_eeo_run_excluded' AND json_extract(r.row_json, '$.run_id') = ?1
    ORDER BY name`, run)
}
