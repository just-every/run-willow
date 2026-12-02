// DATA-002's bridge to Base: retain SQL descriptions while building the native
// batch, then publish native erasure and import retirement in the same transaction.
import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { requireOwner } from '../actor'
import { all, insist, one } from '../core'
import { ownerPredicate } from '../movein/authority'
import { columnKey, importedPersonId, RIPPLING_COLUMNS } from '../movein/sources'
import { HIBOB_COLUMNS, hibobPersonId } from '../movein/hibob-columns'
import { willowTargets } from '../movein/target'
import { erasureTargets } from './import-target'
import { canonicalJson, retireD1ImportCustody, sha256, type D1ImportContext, type D1ImportPerson, type D1Sql, type SourceRecord } from '../../modules/import-kit/src/d1/index'

/** Wrap BEFORE constructing statements, including portability's statements. No
 * D1 implementation internals are inspected; execution still uses the real DB. */
export function captureErasureSql(original: Bindings) {
  const descriptions = new WeakMap<object, D1Sql>()
  function wrap(statement: D1PreparedStatement, sql: string, params: unknown[] = []): D1PreparedStatement {
    const proxy = new Proxy(statement, {
      get(target, property) {
        if (property === 'bind') return (...values: unknown[]) => wrap(target.bind(...values), sql, values)
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    descriptions.set(proxy, { sql, params })
    return proxy
  }
  const database = new Proxy(original.DB, {
    get(target, property) {
      if (property === 'prepare') return (sql: string) => wrap(target.prepare(sql), sql)
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const env = new Proxy(original, { get(target, property) { return property === 'DB' ? database : Reflect.get(target, property, target) } })
  return {
    env,
    sql(statements: D1PreparedStatement[]): D1Sql[] {
      return statements.map(statement => {
        const captured = descriptions.get(statement)
        insist(captured, 'erasure_statement_not_captured', 500)
        return { sql: captured.sql, params: [...captured.params ?? []] }
      })
    },
  }
}

export interface ImportErasureSubject {
  personId: string
  workEmail?: string
  employeeNumber?: string
  memberEmail?: string
  legalName?: string
}

const aliases = {
  id: ['id', 'eeid', 'employeeid'],
  number: ['employeenumber', 'employee', 'employeeno'],
  email: ['workemail', 'email'],
  supervisor: ['supervisoreid', 'supervisorid'],
  managerName: ['reportsto', 'reportingto', 'supervisor', 'jobinformationreportsto'],
}
function payloadOf(record: Pick<SourceRecord, 'payload'>): Record<string, unknown> {
  const payload = record.payload as Record<string, unknown> | null
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
}
function cellsOf(record: Pick<SourceRecord, 'payload'>): Record<string, string> {
  const cells = payloadOf(record).cells
  if (!cells || typeof cells !== 'object' || Array.isArray(cells)) return {}
  return Object.fromEntries(Object.entries(cells).filter((entry): entry is [string, string] => typeof entry[1] === 'string').map(([key, value]) => [columnKey(key), value.trim()]))
}
const field = (cells: Record<string, string>, names: readonly string[]) => names.map(name => cells[name]).find(Boolean) ?? ''
const emailValues = (cells: Record<string, string>, names: string[]) =>
  names.map(name => cells[name]?.toLowerCase()).filter((value): value is string => !!value)
type BamboohrRecord = Pick<SourceRecord, 'kind' | 'payload'>
const history = ({ kind }: BamboohrRecord) => kind === 'jobHistory' || kind === 'compensationHistory'

/** Same source-key precedence as BambooHR's parser, independent of door namespace. */
function bamboohrErasureKey(record: BamboohrRecord): string | null {
  const resolved = payloadOf(record).employeeSourceId
  if (typeof resolved === 'string') return resolved
  const cells = cellsOf(record)
  const ids = history(record) && ('employeeid' in cells || 'eeid' in cells) ? ['employeeid', 'eeid'] : aliases.id
  const id = field(cells, ids), number = field(cells, aliases.number)
  return id ? `id:${id}` : number ? `number:${number}` : null
}

function isHibob(record: Pick<SourceRecord, 'payload'>) {
  // The Base door assigns its own per-plan namespace to retained records.
  const payload = record.payload
  return !!payload && typeof payload === 'object' && !Array.isArray(payload) && payload.provider === 'hibob'
}

function isRippling(record: Pick<SourceRecord, 'payload'>): boolean {
  const payload = record.payload
  return !!payload && typeof payload === 'object' && !Array.isArray(payload) && payload.provider === 'rippling'
}

function importIdentity(record: BamboohrRecord) {
  const cells = cellsOf(record)
  if (isHibob(record)) {
    const id = field(cells, HIBOB_COLUMNS.id), manager = field(cells, HIBOB_COLUMNS.managerId)
    const last = field(cells, HIBOB_COLUMNS.last), preferred = field(cells, HIBOB_COLUMNS.preferred)
    return {
      key: id ? `hibob:id:${id}` : null,
      number: field(cells, HIBOB_COLUMNS.number), email: field(cells, HIBOB_COLUMNS.email),
      supervisor: manager ? `hibob:id:${manager}` : '',
      managerName: field(cells, HIBOB_COLUMNS.managerName),
      names: [field(cells, HIBOB_COLUMNS.first), preferred].filter(first => first && last).map(first => `${first} ${last}`),
    }
  }
  if (isRippling(record)) {
    const id = field(cells, RIPPLING_COLUMNS.id)
    return {
      key: id ? `rippling:id:${id}` : null,
      number: field(cells, RIPPLING_COLUMNS.employeeNumber),
      email: field(cells, RIPPLING_COLUMNS.workEmail),
      supervisor: '', managerName: '', names: [],
    }
  }
  const reportManager = cells.jobinformationreportsto ?? ''
  return {
    key: bamboohrErasureKey(record),
    number: field(cells, aliases.number), email: field(cells, aliases.email),
    supervisor: `id:${field(cells, aliases.supervisor) || (/^\d+$/.test(reportManager) ? reportManager : '')}`,
    managerName: field(cells, aliases.managerName), names: [],
  }
}

function matchesImportedPerson(key: string, personId: string) {
  if (key.startsWith('hibob:id:')) return hibobPersonId(key.slice('hibob:id:'.length)) === personId
  if (key.startsWith('rippling:')) return importedPersonId('rippling', key.slice('rippling:'.length)) === personId
  return importedPersonId('bamboohr', key) === personId
}

export function importErasureContext(env: Bindings, actor: Actor): D1ImportContext {
  requireOwner(actor)
  return { destination: 'people', namespace: 'bamboohr', originalErasurePolicy: 'withdraw-all-job-artifacts', mappingVersion: 'bamboohr-people-1',
    storage: { database: env.DB as never, targets: erasureTargets },
    authorization: { principalId: actor.id, predicate: () => ownerPredicate(actor) } }
}

/** A read-only selector: exact native identity or exact source contact/key only.
 * Peer records that name this manager are withdrawn from undo custody whole;
 * their live rows remain the native erasure planner's responsibility. */
export async function selectImportErasure(env: Bindings, subject: ImportErasureSubject) {
  const employeeNumber = subject.employeeNumber ?? ''
  const emails = new Set([subject.workEmail, subject.memberEmail].filter((value): value is string => !!value).map(value => value.toLowerCase()))
  const ripplingManagerEmails = new Set(emails)
  const hibobNames = new Set(subject.legalName ? [subject.legalName.toLowerCase()] : [])
  const keys = new Set<string>(), loaded: { id: string; sources: SourceRecord[]; entries: { source: SourceRecord; effects: { targetKind: string; value: any }[] }[] }[] = []
  if (employeeNumber) keys.add(`number:${employeeNumber}`)
  // Source ids survive in plan payloads even after a source employee number or
  // email has changed. Decode chunked plans through Base's own loader.
  const { loadPlans } = await import('../../modules/import-kit/src/d1/plans')
  const jobs = await all(env, 'SELECT j.*,s.revision AS custody_revision FROM ik_jobs j LEFT JOIN ik_d1_custody_states s ON s.job_id=j.id WHERE j.destination=? ORDER BY j.id', 'people')
  for (const job of jobs) {
    const plans = await loadPlans([job], env.DB as never, willowTargets.planCodec)
    loaded.push({ id: job.id, entries: plans.get(job.id)!.entries.filter(entry => !entry.erased), sources: plans.get(job.id)!.entries.filter(entry => !entry.erased).map(entry => entry.source) })
    for (const entry of plans.get(job.id)!.entries) {
      if (entry.erased) continue
      const { key, number, email, names } = importIdentity(entry.source)
      const own = entry.effects.some(effect => effect.targetKind === 'person' && effect.targetId === subject.personId)
        || !!key && matchesImportedPerson(key, subject.personId)
        || !!employeeNumber && number === employeeNumber
        || emails.has(email.toLowerCase())
      // A history row can be withdrawn without establishing a new source identity.
      if (own && key && !history(entry.source)) keys.add(key)
      if (own) for (const name of names) hibobNames.add(name.toLowerCase())
      if (own && isRippling(entry.source) && email) {
        ripplingManagerEmails.add(email.toLowerCase())
        keys.add(`rippling:email:${email.toLowerCase()}`)
      }
    }
  }
  const source = (record: SourceRecord) => {
    const { key, number, email, supervisor, managerName } = importIdentity(record)
    const historyManagers = payloadOf(record).historyManagerIds
    return !!key && (keys.has(key) || matchesImportedPerson(key, subject.personId))
      || !!employeeNumber && number === employeeNumber
      || emails.has(email.toLowerCase())
      || keys.has(supervisor)
      || Array.isArray(historyManagers) && historyManagers.some(id => keys.has(id))
      || isRippling(record) && emailValues(cellsOf(record), RIPPLING_COLUMNS.managerEmail).some(email => ripplingManagerEmails.has(email))
      || (isHibob(record) ? hibobNames.has(managerName.toLowerCase()) : !!subject.legalName && managerName === subject.legalName)
  }
  const person: D1ImportPerson = {
    target: { kind: 'person', id: subject.personId },
    values: [...new Set([subject.personId, subject.employeeNumber, subject.workEmail, subject.memberEmail].filter((value): value is string => !!value))],
    related: { source },
  }
  const stagedHashes = new Set<string>()
  for (const job of loaded) for (const entry of job.entries) if (source(entry.source)) {
    if (isRippling(entry.source)) {
      for (const email of emailValues(cellsOf(entry.source), RIPPLING_COLUMNS.managerEmail)) {
        if (ripplingManagerEmails.has(email)) keys.add(`rippling:email:${email}`)
      }
    }
    for (const effect of entry.effects) if (effect.targetKind === 'document' && effect.value?.version?.sha256) {
      const sha = effect.value.version.sha256 as string
      const row = await one<{ n: number }>(env, 'SELECT (SELECT COUNT(*) FROM wl_document_versions WHERE sha256=?1) + (SELECT COUNT(*) FROM wl_retained_records WHERE instr(row_json,?1)>0) AS n', sha)
      if (!row!.n) stagedHashes.add(sha)
    }
  }
  const headers = jobs.map(job => [job.id, job.fingerprint, job.custody_revision])
  const guards: D1Sql[] = [{
    sql: `INSERT INTO wl_guard(code,ok) SELECT 'stale',
      (SELECT COUNT(*) FROM ik_jobs WHERE destination='people')=? AND NOT EXISTS(
        SELECT 1 FROM json_each(?) h WHERE NOT EXISTS(
          SELECT 1 FROM ik_jobs j JOIN ik_d1_custody_states s ON s.job_id=j.id
          WHERE j.id=json_extract(h.value,'$[0]') AND j.fingerprint=json_extract(h.value,'$[1]')
          AND s.revision IS json_extract(h.value,'$[2]')))`,
    params: [headers.length, JSON.stringify(headers)],
  }]
  return { person, pendingBlobs: stagedHashes.size, sourceKeys: [...keys].sort(), jobs: loaded.filter(job => job.sources.some(source)).map(job => job.id), guards, snapshot: sha256(canonicalJson(headers)) }
}

const encode = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
async function keyedDigest(secret: string, key: string) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const source = ['hibob', 'rippling'].find(name => key.startsWith(name + ':'))
  const parts = source ? [source, key.slice(source.length + 1)] : ['bamboohr', key]
  return encode(new Uint8Array(await crypto.subtle.sign('HMAC', material, new TextEncoder().encode(canonicalJson(parts)))))
}

/** Call at confirmation only. The new key and quarantine rows are inserted in
 * the erasure publication, never during preview. A concurrent key creation fails
 * the SQL guard instead of recording digests under the wrong key. */
export async function erasedImportKeyStatements(env: Bindings, sourceKeys: string[], receiptId: string): Promise<D1Sql[]> {
  if (!sourceKeys.length) return []
  const existing = await one<{ secret: string }>(env, 'SELECT secret FROM wl_retention_import_secret WHERE singleton=1')
  const secret = existing?.secret ?? encode(crypto.getRandomValues(new Uint8Array(32)))
  return [
    { sql: 'INSERT OR IGNORE INTO wl_retention_import_secret(singleton,secret) VALUES(1,?)', params: [secret] },
    { sql: "INSERT INTO wl_guard(code,ok) SELECT 'stale',EXISTS(SELECT 1 FROM wl_retention_import_secret WHERE singleton=1 AND secret=?)", params: [secret] },
    ...await Promise.all([...new Set(sourceKeys)].map(async key => ({ sql: 'INSERT OR IGNORE INTO wl_erased_import_keys(digest,receipt_id) VALUES(?,?)', params: [await keyedDigest(secret, key), receiptId] }))),
  ]
}

/** Screening returns only matching positions and erasure receipts. The caller
 * must block publication of these source rows, including a pre-existing plan;
 * never retain their raw payload in a supposedly sanitized rejection record. */
export async function quarantinedImportSources(env: Bindings, records: BamboohrRecord[]) {
  const secret = await one<{ secret: string }>(env, 'SELECT secret FROM wl_retention_import_secret WHERE singleton=1')
  const rows = await all<{ digest: string; receipt_id: string }>(env, 'SELECT digest,receipt_id FROM wl_erased_import_keys')
  insist(secret || !rows.length, 'erasure_import_key_missing', 409)
  if (!secret) return []
  const erased = new Map(rows.map(row => [row.digest, row.receipt_id]))
  const matches: { index: number; receiptId: string }[] = []
  for (const [index, record] of records.entries()) {
    const { key, supervisor } = importIdentity(record)
    const keys = key ? [key] : []
    if (isHibob(record) && supervisor) keys.push(supervisor)
    if (history(record)) {
      const number = field(cellsOf(record), aliases.number)
      if (number) keys.push(`number:${number}`)
    }
    if (isRippling(record)) {
      const emails = emailValues(cellsOf(record), [...RIPPLING_COLUMNS.workEmail, ...RIPPLING_COLUMNS.managerEmail])
      keys.push(...emails.map(email => `rippling:email:${email}`))
    }
    for (const candidate of keys) {
      const receiptId = erased.get(await keyedDigest(secret.secret, candidate))
      if (receiptId) {
        matches.push({ index, receiptId })
        break
      }
    }
  }
  return matches
}

/** Both arrays must come from the capture above. Include the native audit row
 * and receipt in nativeSql; checkpoint is portability.redactionStatements(). */
export async function retireImportCustody(env: Bindings, actor: Actor, subject: ImportErasureSubject,
  nativeSql: D1Sql[], checkpoint: D1Sql[], receiptId: string) {
  const selection = await selectImportErasure(env, subject)
  const quarantine = await erasedImportKeyStatements(env, selection.sourceKeys, receiptId)
  return retireD1ImportCustody(selection.person, [...selection.guards, ...quarantine, ...selection.jobs.map(job => ({ sql: 'INSERT OR REPLACE INTO wl_import_erasure_fences(job_id,receipt_id) VALUES(?,?)', params: [job, receiptId] })), ...nativeSql], importErasureContext(env, actor), checkpoint)
}
