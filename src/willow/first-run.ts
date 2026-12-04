import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import type { Bindings } from '../auth.server'
import { newId, now, one, stmt } from './core'
import { today } from './dates'
import { employerInput } from './employer'
import { Input } from './input'

declare const __WILLOW_FIRST_RUN__: FirstRunContent | null
export const companyFirstRun = __WILLOW_FIRST_RUN__ ?? undefined

const installer = 'system:installer'
const fresh = `NOT EXISTS (SELECT 1 FROM wl_employer)
  AND NOT EXISTS (SELECT 1 FROM oa_bootstrap)
  AND NOT EXISTS (SELECT 1 FROM rer_portability_state WHERE import_job IS NOT NULL OR applying = 1)`

export async function applyFirstRun(env: Bindings, content: FirstRunContent) {
  if (!await one(env, `SELECT 1 WHERE ${fresh}`)) return

  const input = Input.of(content)
  const locale = new Intl.Locale(input.text('locale'))
  const country = input.text('country', { optional: true }) || locale.maximize().region
  if (!country || !/^[A-Z]{2}$/i.test(country)) {
    throw new Error('Provide a two-letter employer country in company.country.')
  }
  const employer = employerInput(Input.of({ ...content, timezone: content.timeZone, country }))
  const about = input.text('about', { optional: true, max: 500 })
  const at = now()
  const announcementId = newId(), versionId = newId()

  // In the same batch, each audit and the optional announcement depend on the
  // preceding insert. The freshness check also runs under the write transaction.
  await env.DB.batch([
    stmt(env, `INSERT INTO wl_employer (singleton, name, timezone, country, currency, updated_at)
      SELECT 1, ?, ?, ?, ?, ? WHERE ${fresh}`, employer.name, employer.timezone, employer.country, employer.currency, at),
    stmt(env, 'INSERT INTO wl_company_setup_pending (singleton) SELECT 1 WHERE changes() = 1'),
    stmt(env, `INSERT INTO wl_audit (at, actor, action, subject, detail)
      SELECT ?, ?, 'first_run.employer', 'employer', ? WHERE changes() = 1`,
      at, installer, JSON.stringify(employer)),
    ...(about ? [
      stmt(env, `INSERT INTO wl_company_announcements (id)
        SELECT ? WHERE changes() = 1 AND NOT EXISTS (SELECT 1 FROM wl_company_announcements)`, announcementId),
      stmt(env, `INSERT INTO wl_company_announcement_versions
        (id, announcement_id, version, title, body, starts_on, pinned, ack_required, audience_kind, retired, recorded_at, recorded_by)
        SELECT ?, ?, 1, 'About our company', ?, ?, 0, 0, 'everyone', 0, ?, ? WHERE changes() = 1`,
        versionId, announcementId, about, today(employer.timezone, at), at, installer),
      stmt(env, `INSERT INTO wl_audit (at, actor, action, subject, detail)
        SELECT ?, ?, 'first_run.announcement', ?, ? WHERE changes() = 1`,
        at, installer, announcementId, JSON.stringify({ versionId, version: 1 })),
    ] : []),
  ])
}
