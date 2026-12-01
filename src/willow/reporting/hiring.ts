import type { Bindings } from '../../auth.server'
import { can, employerZone, type Actor } from '../actor'
import { all, json, now } from '../core'
import { addDays, dayStart, today } from '../dates'
import { hiringOpeningAccess } from '../hiring'

export interface HiringReportDefinition { kind: 'hiring'; name: string; asOf: string }

interface HiringRow {
  opening_id: string; opening_name: string; stages: string
  application_id: string | null; application_name: string | null
  stage: string | null; event_at: number | null
}
interface ApplicationSource { id: string; name: string; source: string }
interface OpeningResult { id: string; name: string; stages: Map<string | null, ApplicationSource[]> }

export async function runHiringReport(env: Bindings, actor: Actor, definition: HiringReportDefinition) {
  const asOf = definition.asOf === 'today' ? actor.today : definition.asOf
  const zone = await employerZone(env), generatedAt = now()
  const cutoff = asOf < today(zone, generatedAt) ? dayStart(addDays(asOf, 1), zone) : generatedAt + 1
  // Check the current opening team in the same statement that reads the historical stage.
  const rows = await all<HiringRow>(env, `SELECT o.id AS opening_id, o.name AS opening_name, o.stages,
      a.id AS application_id, a.name AS application_name, e.to_stage AS stage, e.at AS event_at
    FROM wl_hiring_openings o
    LEFT JOIN wl_hiring_applications a ON a.opening_id=o.id AND a.created_at<?
    LEFT JOIN wl_hiring_events e ON e.seq=(SELECT seq FROM wl_hiring_events
      WHERE application_id=a.id AND at<? ORDER BY at DESC, seq DESC LIMIT 1)
    WHERE o.created_at<? AND ${hiringOpeningAccess}
    ORDER BY o.created_at, o.id, a.created_at, a.id`, cutoff, cutoff, cutoff, +can(actor, 'people.manage'), actor.id)

  const openings = new Map<string, OpeningResult>()
  let totalApplications = 0, unknownApplications = 0, recordedThrough: number | null = null
  for (const row of rows) {
    let opening = openings.get(row.opening_id)
    if (!opening) {
      opening = { id: row.opening_id, name: row.opening_name, stages: new Map(json<string[]>(row.stages, []).map(stage => [stage, []])) }
      openings.set(opening.id, opening)
    }
    if (row.application_id === null || row.application_name === null) continue
    const stage = opening.stages.has(row.stage) ? row.stage : null
    if (!opening.stages.has(stage)) opening.stages.set(stage, [])
    opening.stages.get(stage)!.push({ id: row.application_id, name: row.application_name, source: `/app/hiring/applications/${row.application_id}` })
    totalApplications++
    if (stage === null) unknownApplications++
    if (row.event_at !== null && (recordedThrough === null || row.event_at > recordedThrough)) recordedThrough = row.event_at
  }

  return {
    kind: 'hiring' as const, definition, asOf, generatedAt, scope: 'Permitted hiring openings',
    openings: [...openings.values()].map(({ id, name, stages }) => ({
      id, name, stages: [...stages].map(([stage, applications]) => ({ stage, count: applications.length, applications })),
    })),
    totalApplications, unknownApplications, sourceFreshness: { recordedThrough },
    notes: 'Each application counts once in its last recorded stage through the selected employer-local day, including closed applications. Missing or unrecognized stages are counted as unknown. Current hiring access applies on every date.',
  }
}

export type HiringReportResult = Awaited<ReturnType<typeof runHiringReport>>
