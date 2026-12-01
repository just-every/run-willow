import type { Bindings } from '../auth.server'
import { mailOff, operatorMail } from '../mail.server.mjs'
// @ts-expect-error The vendored Base mail validators have no TypeScript declarations.
import { parseAddress, validateMessage } from '../modules/mail/src/core/validation.mjs'
import type { MailMessage, MailSender } from '../modules/operator-auth/index.mjs'
import { requirePermission, type Actor } from './actor'
import { all, commit, guard, insist, newId, now, one, sha256Hex, stmt, WillowError } from './core'
import type { Input } from './input'

export const HIRING_EMAIL_KINDS = { acknowledgment: 'Acknowledgment', rejection: 'Rejection' } as const
export type EmailKind = keyof typeof HIRING_EMAIL_KINDS
type Template = { kind: EmailKind; revision: number; subject: string; body: string }
type Candidate = { id: string; name: string; contact_email: string }
type Opening = { id: string; name: string }
export type EmailStatus = 'pending' | 'accepted' | 'development' | 'refused' | 'failed' | 'unconfirmed'
type Outcome = { status: EmailStatus; failure: string | null }
type DeliveryBlock = 'candidate_email_off' | 'candidate_email_unavailable' | 'invalid_candidate_email_recipient' | 'invalid_candidate_email_text'

const MERGE_FIELD = /{{(candidate_name|opening_name)}}/g

function emailKind(value: string): EmailKind {
  insist(Object.hasOwn(HIRING_EMAIL_KINDS, value), 'invalid_candidate_email_kind')
  return value as EmailKind
}

function authority(actor: Actor, openingId: string | null = null) {
  // Match currentActor's operator binding and require the current session at the write.
  const sql = `EXISTS(
    SELECT 1 FROM wl_members m
    LEFT JOIN wl_agent_people b ON b.member_id=m.id
    JOIN oa_operators o ON o.id=b.operator_id OR (b.operator_id IS NULL AND lower(o.email)=m.email)
    JOIN oa_sessions s ON s.operator_id=o.id
    WHERE m.id=? AND s.id=? AND m.status='active' AND o.status='active'
      AND s.revoked_at IS NULL AND s.operator_version=o.version AND s.expires_at>?
      AND (o.role='owner'
        OR EXISTS(SELECT 1 FROM wl_effective_permissions WHERE member_id=m.id AND permission='people.manage')
        OR EXISTS(SELECT 1 FROM wl_hiring_team WHERE member_id=m.id AND opening_id=?))
  )`
  return { sql, params: [actor.id, actor.sessionId, now(), openingId] }
}

export async function hiringEmailTemplates(env: Bindings, actor: Actor) {
  requirePermission(actor, 'people.manage')
  return all<Template>(env, 'SELECT kind,revision,subject,body FROM wl_hiring_email_templates ORDER BY kind')
}

export async function saveHiringEmailTemplate(env: Bindings, actor: Actor, input: Input) {
  requirePermission(actor, 'people.manage')
  input.only(['kind', 'revision', 'subject', 'body', 'returnTo'])
  const kind = emailKind(input.text('kind'))
  const revision = input.integer('revision', { min: 1 })!
  const subject = input.text('subject', { max: 200 })
  const body = input.text('body', { max: 4000 }).replace(/\r\n?/g, '\n')
  insist(!/[\x00-\x1f\x7f\u2028\u2029]/.test(subject) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body), 'invalid_candidate_email_text')
  insist([subject, body].every(value => !/\{\{|\}\}/.test(value.replace(MERGE_FIELD, ''))), 'invalid_candidate_email_field')
  const live = authority(actor)
  await commit(env, [
    guard(env, 'stale', live.sql, ...live.params),
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_hiring_email_templates WHERE kind=? AND revision=?)', kind, revision),
    stmt(env, 'UPDATE wl_hiring_email_templates SET subject=?,body=?,revision=revision+1 WHERE kind=?', subject, body, kind),
  ], { actor: actor.id, action: 'hiring.email.template.save', subject: kind, detail: { revision: revision + 1 } })
  return { kind, revision: revision + 1, notice: 'Email template saved.' }
}

function mailbox(value: string): string | null {
  try { return parseAddress(value).email } catch { return null }
}

function blockedDelivery(provider: Bindings['MAIL_PROVIDER'], sender: MailSender | undefined, mail: MailMessage): DeliveryBlock | null {
  if (provider === 'none') return 'candidate_email_off'
  if (!provider || !sender || !mailbox(mail.from)) return 'candidate_email_unavailable'
  if (mailbox(mail.to[0]) !== mail.to[0]) return 'invalid_candidate_email_recipient'
  try {
    validateMessage(mail, provider)
    return null
  } catch {
    return 'invalid_candidate_email_text'
  }
}

async function prepareCandidateEmail(env: Bindings, candidate: Candidate, opening: Opening, selection: string) {
  const kind = emailKind(selection)
  const template = (await one<Template>(env, 'SELECT kind,revision,subject,body FROM wl_hiring_email_templates WHERE kind=?', kind))!
  const fields = { candidate_name: candidate.name, opening_name: opening.name }
  const render = (value: string) => value.replace(MERGE_FIELD, (_, field: keyof typeof fields) =>
    fields[field].replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ' '))
  const message = { kind, revision: template.revision, to: candidate.contact_email, from: env.MAIL_FROM ?? '', subject: render(template.subject), text: render(template.body) }
  const html = message.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\n', '<br>')
  const mail: MailMessage = {
    deliveryId: newId(), from: message.from, to: [message.to], subject: message.subject, text: message.text, html: `<div>${html}</div>`,
    headers: { 'Auto-Submitted': 'auto-generated' },
  }
  const sender = operatorMail(env)
  const local = env.RER_DEMO === '1' || env.AUTH_LOCAL === 'true'
  const provider = local && !mailOff(env) ? 'development' : env.MAIL_PROVIDER
  const digest = await sha256Hex(JSON.stringify([candidate.id, message]))
  return { preview: { ...message, digest, blocked: blockedDelivery(provider, sender, mail) }, sender, provider, mail }
}

export async function previewCandidateEmail(env: Bindings, candidate: Candidate, opening: Opening, selection: string) {
  return (await prepareCandidateEmail(env, candidate, opening, selection)).preview
}

async function deliver(sender: MailSender, mail: MailMessage): Promise<Outcome> {
  try {
    const result = await sender.send(mail)
    if (result.status === 'accepted' || result.status === 'development') return { status: result.status, failure: null }
    if (result.status === 'uncertain') return { status: 'unconfirmed', failure: 'mail_unconfirmed' }
    return { status: 'refused', failure: 'mail_refused' }
  } catch {
    return { status: 'failed', failure: 'mail_failed' }
  }
}

export async function sendCandidateEmail(env: Bindings, actor: Actor, candidate: Candidate, opening: Opening, input: Input) {
  input.only(['application', 'kind', 'digest', 'returnTo'])
  const { preview, sender, provider, mail } = await prepareCandidateEmail(env, candidate, opening, input.text('kind'))
  insist(preview.digest === input.text('digest', { max: 64 }), 'stale', 409)
  insist(!preview.blocked && sender, preview.blocked ?? 'candidate_email_unavailable', 409)
  const { kind, revision } = preview
  const id = mail.deliveryId
  const source = `EXISTS(SELECT 1 FROM wl_hiring_applications a JOIN wl_hiring_openings o ON o.id=a.opening_id
    WHERE a.id=? AND o.id=? AND a.contact_email=? AND a.name=? AND o.name=?)`
  const sourceParams = [candidate.id, opening.id, preview.to, candidate.name, opening.name]
  const live = authority(actor, opening.id)
  // Reserve before contacting the provider. A replay or an interrupted response cannot send again.
  try {
    await commit(env, [
      guard(env, 'stale', live.sql, ...live.params),
      guard(env, 'stale', source, ...sourceParams),
      guard(env, 'stale', 'NOT EXISTS(SELECT 1 FROM wl_hiring_email_deliveries WHERE application_id=? AND kind=?)', candidate.id, kind),
      guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_hiring_email_templates WHERE kind=? AND revision=?)', kind, revision),
      stmt(env, "INSERT INTO wl_hiring_email_deliveries(id,application_id,kind,template_revision,attempted_at,status,provider) VALUES (?,?,?,?,?,'pending',?)",
        id, candidate.id, kind, revision, now(), provider),
    ], { actor: actor.id, action: 'hiring.email.attempt', subject: candidate.id, detail: { kind, revision } })
  } catch (error) {
    if (!(error instanceof WillowError && error.code === 'stale')) throw error
    const current = authority(actor, opening.id)
    const prior = await one<Outcome & { id: string }>(env,
      `SELECT id,status,failure FROM wl_hiring_email_deliveries WHERE application_id=? AND kind=? AND ${source} AND ${current.sql}`,
      candidate.id, kind, ...sourceParams, ...current.params)
    if (!prior) throw error
    return { ...prior, kind, notice: 'This email already has a delivery attempt. See the application timeline.' }
  }
  const current = authority(actor, opening.id)
  const permitted = await one(env, `SELECT 1 FROM wl_hiring_email_deliveries WHERE id=? AND ${source} AND ${current.sql}`,
    id, ...sourceParams, ...current.params)
  const outcome: Outcome = permitted ? await deliver(sender, mail) : { status: 'refused', failure: 'access_changed' }
  try {
    await commit(env, [
      guard(env, 'stale', 'EXISTS(SELECT 1 FROM wl_hiring_email_deliveries WHERE id=?)', id),
      stmt(env, 'UPDATE wl_hiring_email_deliveries SET status=?,failure=? WHERE id=?', outcome.status, outcome.failure, id),
    ], { actor: actor.id, action: 'hiring.email.delivery', subject: candidate.id, detail: { kind, ...outcome } })
  } catch (error) {
    // Erasure during transport may already have removed the live delivery record.
    if (!(error instanceof WillowError && error.code === 'stale')) throw error
  }
  return { id, kind, ...outcome, notice: 'See the application timeline for the email status.' }
}
