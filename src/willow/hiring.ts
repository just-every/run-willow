import { agentAttribution } from './agent-attribution'
import type { Bindings } from '../auth.server'
import { can, requirePermission, type Actor } from './actor'
import { all, auditRead, commit, guard, insist, json, newId, now, one, sha256Hex, stmt, WillowError } from './core'
import type { Input } from './input'
import { store, serve } from './files'
import { employer } from './employer'

interface Posting {
 posting_department: string
 posting_location: string
 posting_employment_type: string
 posting_description: string
 posting_pay_basis: 'salary' | 'hourly'
 posting_pay_min_cents: number
 posting_pay_max_cents: number
}
type PostingStatus = 'draft' | 'approved' | 'published' | 'closed'
interface Opening extends Partial<Posting> {
 id: string; name: string; stages: string; revision: number; created_at: number; posting_status: PostingStatus
}
interface Application { id: string; opening_id: string; name: string; contact_email: string; source: string; stage: string; revision: number; created_at: number }
const applicationFields = 'id,opening_id,name,contact_email,source,stage,revision,created_at'
const postingFields = 'id,name,posting_department,posting_location,posting_employment_type,posting_description,posting_pay_basis,posting_pay_min_cents,posting_pay_max_cents'
const careersSource = 'Careers page'
const hr = (actor: Actor) => can(actor, 'people.manage')

async function opening(env: Bindings, actor: Actor, id: string) {
 const row = await one<Opening>(env, 'SELECT * FROM wl_hiring_openings WHERE id=?', id)
 insist(row && (hr(actor) || await one(env, 'SELECT 1 FROM wl_hiring_team WHERE opening_id=? AND member_id=?', id, actor.id)), 'not_found', 404)
 return row
}
async function application(env: Bindings, actor: Actor, id: string) {
 const row = await one<Application>(env, `SELECT ${applicationFields} FROM wl_hiring_applications WHERE id=?`, id)
 insist(row, 'not_found', 404)
 return { row, opening: await opening(env, actor, row.opening_id) }
}
// Recheck current access and the team revision inside every business transaction.
function accessGuard(env: Bindings, actor: Actor, row: Pick<Opening, 'id' | 'revision'>, admin = false) {
 return guard(env, 'stale', `EXISTS(SELECT 1 FROM wl_hiring_openings WHERE id=? AND revision=?)
 AND EXISTS(SELECT 1 FROM wl_members WHERE id=? AND status='active')
 AND (?=1 OR EXISTS(SELECT 1 FROM wl_effective_permissions WHERE member_id=? AND permission='people.manage')
 OR (?=0 AND EXISTS(SELECT 1 FROM wl_hiring_team WHERE opening_id=? AND member_id=?)))`,
 row.id, row.revision, actor.id, actor.owner ? 1 : 0, actor.id, admin ? 1 : 0, row.id, actor.id)
}
async function teamStatements(env: Bindings, id: string, members: string[]) {
 insist(members.length > 0 && members.length <= 100 && new Set(members).size === members.length, 'invalid_team')
 const statements = []
 for (const member of members) {
  insist(member.length <= 100, 'invalid_team')
  const valid = await one(env, `SELECT 1 FROM wl_members m JOIN oa_operators o ON lower(o.email)=m.email WHERE m.id=? AND m.status='active' AND o.status='active'`, member)
  insist(valid, 'inactive_team_member')
  statements.push(guard(env, 'stale', `EXISTS(SELECT 1 FROM wl_members m JOIN oa_operators o ON lower(o.email)=m.email WHERE m.id=? AND m.status='active' AND o.status='active')`, member))
  statements.push(stmt(env, 'INSERT INTO wl_hiring_team(opening_id,member_id) VALUES (?,?)', id, member))
 }
 return statements
}

export async function createHiringOpening(env: Bindings, actor: Actor, input: Input) {
 requirePermission(actor, 'people.manage')
 const name = input.text('name'), stages = input.list('stages'), members = input.list('members')
 insist(stages.length >= 2 && stages.length <= 20 && new Set(stages).size === stages.length && stages.every(s => s.length <= 80), 'invalid_stages')
 const id = newId(), at = now(), team = await teamStatements(env, id, members)
 await commit(env, [stmt(env, 'INSERT INTO wl_hiring_openings(id,name,stages,created_at) VALUES (?,?,?,?)', id, name, JSON.stringify(stages), at), accessGuard(env, actor, { id, revision: 1 }, true), ...team],
 { actor: actor.id, action: 'hiring.opening.create', subject: id })
 return { id, revision: 1 }
}
export async function setHiringTeam(env: Bindings, actor: Actor, input: Input) {
 requirePermission(actor, 'people.manage')
 const row = await opening(env, actor, input.text('opening')), revision = input.integer('revision', { min: 1 })
 insist(row.revision === revision, 'stale', 409)
 const team = await teamStatements(env, row.id, input.list('members'))
 await commit(env, [accessGuard(env, actor, row, true), stmt(env, 'DELETE FROM wl_hiring_team WHERE opening_id=?', row.id), ...team,
 stmt(env, 'UPDATE wl_hiring_openings SET revision=revision+1 WHERE id=?', row.id)], { actor: actor.id, action: 'hiring.team.set', subject: row.id })
 return { id: row.id, revision: row.revision + 1 }
}
function candidateFields(input: Input) {
 const name = input.text('name')
 const email = input.text('contactEmail', { max: 254 }).toLowerCase()
 insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'invalid_email')
 return { name, email }
}

function insertCandidate(env: Bindings, id: string, openingId: string, name: string, email: string, source: string, stage: string, at: number, requestHash: string | null = null) {
 return stmt(env, 'INSERT INTO wl_hiring_applications(id,opening_id,name,contact_email,source,stage,created_at,careers_request_hash) VALUES (?,?,?,?,?,?,?,?)',
  id, openingId, name, email, source, stage, at, requestHash)
}

export async function addHiringCandidate(env: Bindings, actor: Actor, input: Input) {
 const row = await opening(env, actor, input.text('opening')), source = input.text('source')
 const { name, email } = candidateFields(input)
 const id = newId(), stage = json<string[]>(row.stages, [])[0], at = now()
 await commit(env, [accessGuard(env, actor, row),
 insertCandidate(env, id, row.id, name, email, source, stage, at),
 stmt(env, `INSERT INTO wl_hiring_events(application_id,actor,kind,to_stage,at,agent_label) VALUES (?,?,'created',?,?,?)`, id, actor.id, stage, at, agentAttribution(env)?.actor.label??null)],
 { actor: actor.id, action: 'hiring.candidate.create', subject: id })
 return { id, stage, revision: 1 }
}

function postingPay(input: Input, field: string) {
 const value = input.text(field, { max: 10 })
 insist(/^\d{1,7}(\.\d{1,2})?$/.test(value) && Number(value) > 0, 'invalid_posting_pay')
 return Math.round(Number(value) * 100)
}

export async function updateHiringPosting(env: Bindings, actor: Actor, input: Input) {
 requirePermission(actor, 'people.manage')
 const row = await opening(env, actor, input.text('opening'))
 const revision = input.integer('revision', { min: 1 })
 insist(row.revision === revision, 'stale', 409)
 const action = input.text('action')
 let status: PostingStatus = row.posting_status
 let update: D1PreparedStatement
 if (action === 'save') {
  insist(status === 'draft', 'invalid_posting_transition', 409)
  const department = input.text('department'), location = input.text('location'), employmentType = input.text('employmentType')
  const description = input.text('description', { max: 4000 }), basis = input.text('payBasis')
  const minimum = postingPay(input, 'minimumPay'), maximum = postingPay(input, 'maximumPay')
  insist((basis === 'salary' || basis === 'hourly') && minimum <= maximum, 'invalid_posting_pay')
  update = stmt(env, `UPDATE wl_hiring_openings SET posting_department=?,posting_location=?,posting_employment_type=?,
   posting_description=?,posting_pay_basis=?,posting_pay_min_cents=?,posting_pay_max_cents=?,revision=revision+1 WHERE id=?`,
   department, location, employmentType, description, basis, minimum, maximum, row.id)
 } else {
  if (action === 'approve' && status === 'draft') {
   insist(row.posting_pay_min_cents, 'posting_details_required', 409)
   status = 'approved'
  } else if (action === 'publish' && status === 'approved') {
   status = 'published'
  } else if (action === 'close' && status === 'published') {
   status = 'closed'
  } else {
   throw new WillowError('invalid_posting_transition', 409)
  }
  update = stmt(env, 'UPDATE wl_hiring_openings SET posting_status=?,revision=revision+1 WHERE id=?', status, row.id)
 }
 await commit(env, [
  guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_hiring_openings WHERE id=? AND revision=?)', row.id, revision),
  guard(env, 'access_changed', `EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
   JOIN wl_members m ON m.id=? LEFT JOIN wl_agent_people b ON b.member_id=m.id
   WHERE s.id=? AND s.revoked_at IS NULL AND s.operator_version=o.version AND s.expires_at>?
   AND (b.operator_id=o.id OR (b.operator_id IS NULL AND m.email=lower(o.email))) AND m.status='active' AND o.status='active'
   AND (o.role='owner' OR EXISTS(SELECT 1 FROM wl_effective_permissions WHERE member_id=m.id AND permission='people.manage')))`,
   actor.id, actor.sessionId, now()),
  update,
 ], { actor: actor.id, action: `hiring.posting.${action}`, subject: row.id })
 return { id: row.id, revision: row.revision + 1, status }
}

type PublicOpening = { id: string; name: string } & Posting

export async function careersOpenings(env: Bindings) {
 const company = await employer(env)
 insist(company, 'not_found', 404)
 const openings = await all<PublicOpening>(env, `SELECT ${postingFields} FROM wl_hiring_openings
  WHERE posting_status='published' ORDER BY name,id`)
 return { company: company.name, openings }
}

export async function careersOpening(env: Bindings, id: string) {
 const company = await employer(env)
 const opening = await one<PublicOpening>(env, `SELECT ${postingFields} FROM wl_hiring_openings WHERE id=? AND posting_status='published'`, id)
 insist(company && opening, 'not_found', 404)
 return { company: company.name, opening }
}

export async function applyForOpening(env: Bindings, id: string, input: Input) {
 input.only(['name', 'contactEmail', 'submission'])
 const job = await one<Pick<Opening, 'id' | 'stages'>>(env, "SELECT id,stages FROM wl_hiring_openings WHERE id=? AND posting_status='published'", id)
 insist(job, 'not_found', 404)
 const { name, email } = candidateFields(input)
 const submission = input.text('submission', { max: 36 })
 insist(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(submission), 'invalid_submission')
 const requestHash = await sha256Hex(submission)
 const applicationId = newId(), stage = json<string[]>(job.stages, [])[0]
 try {
  await commit(env, [
   guard(env, 'opening_unavailable', "EXISTS(SELECT 1 FROM wl_hiring_openings WHERE id=? AND posting_status='published')", id),
   guard(env, 'application_retried', 'NOT EXISTS(SELECT 1 FROM wl_hiring_applications WHERE opening_id=? AND careers_request_hash=?)', id, requestHash),
   insertCandidate(env, applicationId, id, name, email, careersSource, stage, now(), requestHash),
  ], { actor: 'careers.applicant', action: 'hiring.candidate.create', subject: applicationId })
 } catch (error) {
  if (!(error instanceof WillowError) || error.code !== 'application_retried') throw error
  const existing = await one<Pick<Application, 'name' | 'contact_email'>>(env,
   'SELECT name,contact_email FROM wl_hiring_applications WHERE opening_id=? AND careers_request_hash=?', id, requestHash)
  insist(existing?.name === name && existing.contact_email === email, 'submission_conflict', 409)
 }
 return { submitted: true }
}
export async function moveHiringCandidate(env: Bindings, actor: Actor, input: Input) {
 const { row, opening: job } = await application(env, actor, input.text('application'))
 insist(!await one(env,'SELECT 1 FROM wl_hiring_closures WHERE application_id=?',row.id),'application_closed',409)
 const revision = input.integer('revision', { min: 1 }), stage = input.text('stage', { max: 80 })
 insist(row.revision === revision, 'stale', 409)
 insist(json<string[]>(job.stages, []).includes(stage) && stage !== row.stage, 'invalid_stage')
 await commit(env, [accessGuard(env, actor, job),
 guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_hiring_applications WHERE id=? AND revision=?)', row.id, revision),
 guard(env,'application_closed','NOT EXISTS(SELECT 1 FROM wl_hiring_closures WHERE application_id=?)',row.id),
 stmt(env, 'UPDATE wl_hiring_applications SET stage=?,revision=revision+1 WHERE id=?', stage, row.id),
 stmt(env, `INSERT INTO wl_hiring_events(application_id,actor,kind,from_stage,to_stage,at,agent_label) VALUES (?,?,'stage',?,?,?,?)`, row.id, actor.id, row.stage, stage, now(), agentAttribution(env)?.actor.label??null)],
 { actor: actor.id, action: 'hiring.candidate.move', subject: row.id, detail: { revision: row.revision + 1 } })
 return { id: row.id, stage, revision: row.revision + 1 }
}
export async function scoreHiringCandidate(env: Bindings, actor: Actor, input: Input) {
 const { row, opening: job } = await application(env, actor, input.text('application'))
 // A scorecard always belongs to the current interviewer, never a supplied author.
 const evidence = input.text('evidence', { max: 4000 }), version = input.integer('version', { min: 0 })!
 const current = (await one<{ version: number }>(env, 'SELECT COALESCE(MAX(version),0) AS version FROM wl_hiring_scorecards WHERE application_id=? AND author=?', row.id, actor.id))!.version
 insist(current === version, 'stale', 409)
 const id = newId()
 await commit(env, [accessGuard(env, actor, job),
 guard(env, 'stale', '(SELECT COALESCE(MAX(version),0) FROM wl_hiring_scorecards WHERE application_id=? AND author=?)=?', row.id, actor.id, version),
 stmt(env, 'INSERT INTO wl_hiring_scorecards(id,application_id,author,version,evidence,created_at,agent_label) VALUES (?,?,?,?,?,?,?)', id, row.id, actor.id, version + 1, evidence, now(), agentAttribution(env)?.actor.label??null)],
 { actor: actor.id, action: 'hiring.scorecard.record', subject: row.id, detail: { version: version + 1 } })
 return { id, version: version + 1 }
}
// Resume corrections append a version. Current opening authority is shared
// with candidate reads; there is no employee-document or identity-link grant.
export async function addHiringResume(env: Bindings, actor: Actor, input: Input) {
 const { row, opening: job } = await application(env, actor, input.text('application'))
 const version = input.integer('version', { min: 0 })!
 const current = (await one<{ version: number }>(env, 'SELECT COALESCE(MAX(version),0) AS version FROM wl_hiring_resumes WHERE application_id=?', row.id))!.version
 insist(current === version, 'stale', 409)
 const file = (await input.file('file', { maxBytes: 10_000_000 }))!
 const stored = await store(env, file), id = newId()
 await commit(env, [accessGuard(env, actor, job),
 guard(env, 'stale', '(SELECT COALESCE(MAX(version),0) FROM wl_hiring_resumes WHERE application_id=?)=?', row.id, version),
 stmt(env, 'INSERT INTO wl_hiring_resumes(id,application_id,version,filename,media_type,size,sha256,uploaded_by,uploaded_at) VALUES (?,?,?,?,?,?,?,?,?)',
 id, row.id, version + 1, stored.filename, stored.mediaType, stored.size, stored.sha256, actor.id, now())],
 { actor: actor.id, action: 'hiring.resume.add', subject: row.id, detail: { version: version + 1 } })
 return { id, version: version + 1 }
}

export async function hiringResume(env: Bindings, actor: Actor, applicationId: string, resumeId: string) {
 await application(env, actor, applicationId)
 const resume = await one(env, 'SELECT * FROM wl_hiring_resumes WHERE id=? AND application_id=?', resumeId, applicationId)
 insist(resume, 'not_found', 404)
 await auditRead(env, actor.id, 'hiring.resume.download', applicationId, { resume: resume.id })
 return serve(env, { filename: resume.filename, mediaType: resume.media_type, size: resume.size, sha256: resume.sha256 }, { download: true })
}

export async function hiringOpenings(env: Bindings, actor: Actor) {
 const rows = await all<Opening>(env, `SELECT o.* FROM wl_hiring_openings o WHERE ?=1 OR EXISTS(SELECT 1 FROM wl_hiring_team t WHERE t.opening_id=o.id AND t.member_id=?) ORDER BY o.created_at,o.id`, hr(actor) ? 1 : 0, actor.id)
 return rows.map(row => ({ ...row, stages: json<string[]>(row.stages, []) }))
}
export async function hiringOpening(env: Bindings, actor: Actor, id: string) {
 const row = await opening(env, actor, id)
 const candidates = await all<Application>(env, `SELECT ${applicationFields} FROM wl_hiring_applications WHERE opening_id=? ORDER BY created_at,id`, id)
 const team = await all(env, 'SELECT member_id FROM wl_hiring_team WHERE opening_id=? ORDER BY member_id', id)
 await auditRead(env, actor.id, 'hiring.opening.read', id)
 return { ...row, stages: json<string[]>(row.stages, []), team, candidates }
}
export async function hiringApplication(env: Bindings, actor: Actor, id: string) {
 const { row, opening: job } = await application(env, actor, id)
 const timeline = await all(env, 'SELECT e.seq,e.actor,COALESCE(e.agent_label,m.name) AS actorName,e.kind,e.from_stage,e.to_stage,e.at FROM wl_hiring_events e JOIN wl_members m ON m.id=e.actor WHERE e.application_id=? ORDER BY e.seq', id)
 // Public intake has no member actor. Its first stage is fixed on the opening.
 if (await one(env, 'SELECT 1 FROM wl_hiring_applications WHERE id=? AND careers_request_hash IS NOT NULL', id)) {
  timeline.unshift({ seq: 0, actor: null, actorName: careersSource, kind: 'created', from_stage: null, to_stage: json<string[]>(job.stages, [])[0], at: row.created_at })
 }
 const scorecards = await all(env, 'SELECT s.id,s.author,COALESCE(s.agent_label,m.name) AS authorName,s.version,s.evidence,s.created_at FROM wl_hiring_scorecards s JOIN wl_members m ON m.id=s.author WHERE s.application_id=? ORDER BY s.created_at,s.id', id)
 await auditRead(env, actor.id, 'hiring.candidate.read', id)
 const resumes = await all(env, 'SELECT id,version,filename,media_type,size,sha256,uploaded_by,uploaded_at FROM wl_hiring_resumes WHERE application_id=? ORDER BY version DESC', id)
 const closure = await one<{outcome:string;closed_at:number}>(env,'SELECT outcome,closed_at FROM wl_hiring_closures WHERE application_id=?',id)
 return { ...row, timeline, scorecards, resumes, closure }
}
