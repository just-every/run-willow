import { customImportSource } from '../custom-fields/import'
import { undoTargetLabel } from './blocker-labels'
import { doorHistory } from './authority'
// Employee report move-in, with optional BambooHR companion files. BambooHR uses
// BambooHR's documented field names (or their report column labels), an
// optional time-off balance CSV and an optional documents ZIP with a
// manifest. Through Base's import kit: a dry-run preview that writes nothing,
// apply bound to the reviewed fingerprint, a durable journal with retained
// originals, re-import that adds nothing, and strict undo that removes only an
// untouched batch. Balances arrive as proposals that a leave manager signs
// off; documents land in their private category, never the directory.
import { validateImportedOrganization } from '../organization-import'
import type { Bindings } from '../../auth.server'
import { rollbackD1Import, undoD1Import, canonicalJson, sha256, type D1ImportContext, type SourceBundle, type SourceRecord, type Json, type TargetEffect, type ImportMapping, type MappingResult } from '../../modules/import-kit/src/d1/index'
import { requirePermission, type Actor } from '../actor'
import { WillowError, all, commit, insist, one, sha256Hex } from '../core'
import { isDate } from '../dates'
import { sniff } from '../files'
import type { Input } from '../input'
import { readCsv, readXlsx, unzip, type Table } from './tables'
import { readBamboohrReport } from './bamboohr-json'
import { sourceIdentity } from '../../modules/import-kit/src/provenance/identity'
import { KINDS, willowTargets } from './target'
import { recordTables, validateRowValues, CONTACTS } from '../record-tables/schema'
import { HISTORY_FILES, HISTORY_REASON, INCLUDED_HISTORY, historyEvents, historyFingerprint, historyKinds, historyPay, historyTimeline, readHistory,
  type HistoryKind, type HistoryRow, type ImportedJob, type ImportedPay } from './history'

import { columnKey as normal, IMPORT_SOURCES, importedPersonId, RIPPLING_COLUMNS, type ImportSource } from './sources'

const legacyNamespace = 'bamboohr', legacyVersion = IMPORT_SOURCES.bamboohr.version, destination = 'people'
const FILE_BYTES = 8_000_000
const ripplingEmploymentTypes = new Map([
  ['full time', 'full_time'], ['part time', 'part_time'], ['casual', 'casual'],
  ['fixed term', 'fixed_term'], ['temporary', 'fixed_term'],
])

const EMPLOYEE_COLUMNS: Record<string, string[]> = {
  id: ['id', 'eeid', 'employeeid'], employeeNumber: ['employeenumber', 'employee', 'employeeno'], firstName: ['firstname'], lastName: ['lastname'], preferredName: ['preferredname'],
  workEmail: ['workemail'], homeEmail: ['homeemail', 'personalemail'], mobilePhone: ['mobilephone', 'mobile'], address1: ['address1', 'addressline1'], address2: ['address2', 'addressline2'],
  city: ['city'], state: ['state', 'stateprovince'], zipcode: ['zipcode', 'zip', 'postcode', 'postalcode'], country: ['country'], dateOfBirth: ['dateofbirth', 'birthdate'],
  hireDate: ['hiredate'], terminationDate: ['terminationdate'], status: ['status'], employmentStatus: ['employmentstatus'], jobTitle: ['jobtitle'], department: ['department'], location: ['location'],
  supervisorEId: ['supervisoreid', 'supervisorid'], reportsTo: ['reportsto', 'reportingto', 'supervisor'], payRate: ['payrate'], payType: ['paytype'], paidPer: ['paidper', 'payper'],
  currency: ['currency', 'currencycode'],
}
const ALIASES = {
  ...EMPLOYEE_COLUMNS,
  timeOffType: ['timeofftype', 'type', 'timeoffcategory'], balance: ['balance', 'available'], units: ['units', 'unit'], asOf: ['asof', 'date', 'balancedate'],
  file: ['file', 'filename'], category: ['category'], title: ['title', 'name', 'documentname'],
}

// The current saved-report API uses dataset keys for some standard fields.
const REPORT_ALIASES = {
  ...EMPLOYEE_COLUMNS,
  id: ['eeid', 'employeeid', 'id'],
  workEmail: ['email', 'workemail'],
  status: ['status', 'employeestatus'],
  employmentStatus: ['employmentstatus', 'employmentstatusstatus', 'employmentstatusemploymentstatus'],
  jobTitle: ['jobtitle', 'jobinformationjobtitle'],
  department: ['department', 'jobinformationdepartment'],
  location: ['location', 'jobinformationlocation'],
  reportsTo: ['reportsto', 'reportingto', 'supervisor', 'jobinformationreportsto'],
}

function reader(header: string[], aliases: Record<string, string[]> = ALIASES) {
  const columns = header.map(normal)
  const index = Object.fromEntries(Object.entries(aliases).map(([field, names]) => [field, aliases === ALIASES ? columns.findIndex(column => names.includes(column)) : names.map(name => columns.indexOf(name)).find(index => index >= 0) ?? -1]))
  return { index, has: (field: string) => (index[field] ?? -1) >= 0, get: (cells: string[], field: string) => (cells[index[field]] ?? '').trim() }
}

export type DateOrder = 'DMY' | 'MDY' | 'YMD'
export function parseDate(value: string, order: DateOrder): string | null {
  const text = value.trim()
  if (!text || /^0{4}-0{2}-0{2}$/.test(text)) return null
  const ymd = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/)
  const iso = (y: number, m: number, d: number) => { const date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; return isDate(date) ? date : null }
  if (ymd) return iso(+ymd[1], +ymd[2], +ymd[3])
  const parts = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
  if (!parts || order === 'YMD') return null
  return order === 'DMY' ? iso(+parts[3], +parts[2], +parts[1]) : iso(+parts[3], +parts[1], +parts[2])
}

interface KitFile { filename: string; bytes: Uint8Array }

export async function kitFile(input: Input, name: string, optional: boolean): Promise<KitFile | null> {
  if (input.has(`${name}_b64`)) {
    const base64 = input.text(`${name}_b64`, { max: 12_000_000 })
    insist(/^[A-Za-z0-9+/]*={0,2}$/.test(base64), 'invalid_base64')
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0))
    insist(bytes.length > 0 && bytes.length <= FILE_BYTES, 'file_size')
    return { filename: input.text(`${name}_name`, { max: 200 }), bytes }
  }
  return await input.file(name, { optional, maxBytes: FILE_BYTES })
}

async function table(file: KitFile): Promise<Table> {
  if (/\.xlsx$/i.test(file.filename) || (file.bytes[0] === 0x50 && file.bytes[1] === 0x4b)) return (await readXlsx(file.bytes))[0] ?? { name: file.filename, rows: [] }
  return readCsv(file.bytes, file.filename)
}

const hex = (text: string) => sha256(text)
function targetIdsFor(source: ImportSource) {
  return {
    department: (name: string) => hex(`willow:${source}:department:${name.toLowerCase()}`),
    location: (name: string) => hex(`willow:${source}:location:${name.toLowerCase()}`),
    person: (key: string) => importedPersonId(source, key),
    period: (key: string, start: string) => hex(`willow:${source}:period:${key}:${start}`),
    account: (key: string, type: string) => hex(`willow:${source}:account:${key}:${type.toLowerCase()}`),
    document: (key: string, file: string) => hex(`willow:${source}:document:${key}:${file}`),
    record: (key: string, table: string, row: string) => hex(`willow:${source}:record:${key}:${table}:${row}`),
  }
}

export interface Preview {
  fingerprint: string
  counts: Json
  people: { active: number; former: number; upcoming: number }
  create: { departments: string[]; locations: string[] }
  rejected: { location: string; reason: string }[]
  unknowns: { person: string; missing: string[] }[]
  attention: { location: string; sourceId?: string; reason: string }[]
  balances: { person: string; type: string; hours: string; asOf: string; policy: string }[]
  documents: { person: string; title: string; category: string }[]
  tables: { person: string; table: string; rows: number }[]
  history: { employeeSourceId?: string; person: string; date: string; kind: string; jobTitle?: string; pay?: ImportedPay }[]
  gaps: string[]
  carry: Record<string, string>
}

export async function prepareMoveIn(env: Bindings, input: Input, namespace: ImportSource) {
  const { label: provider, version: mappingVersion } = IMPORT_SOURCES[namespace]
  const rippling = namespace === 'rippling'
  const targetIds = targetIdsFor(namespace)
  const employer = await one<{ timezone: string; currency: string }>(env, 'SELECT timezone, currency FROM wl_employer')
  insist(employer, 'employer_not_configured', 409)
  const order = (input.text('dateFormat', { optional: true, max: 3 }) || 'YMD') as DateOrder
  insist(['DMY', 'MDY', 'YMD'].includes(order), 'invalid_date_format')
  const scheduleId = input.text('schedule', { optional: true, max: 100 }) || null
  if (scheduleId) insist(await one(env, 'SELECT 1 FROM wl_schedules WHERE id = ?', scheduleId), 'schedule_not_found', 404)
  const employees = (await kitFile(input, 'employees', false))!
  const balances = await kitFile(input, 'balances', true), documents = await kitFile(input, 'documents', true), tableFile = await kitFile(input, 'tables', true)
  if (rippling) {
    insist(/\.csv$/i.test(employees.filename), 'rippling_csv_required')
    insist(!balances && !documents && !tableFile, 'rippling_employee_report_only')
  }
  const carry: Record<string, string> = { dateFormat: order, ...(scheduleId ? { schedule: scheduleId } : {}) }
  const occurrences=new Map<string,number>()
  const artifacts: SourceBundle['artifacts'] = []
  let records: SourceRecord[] = []
  const addArtifact = async (file: KitFile, key: string) => {
    const base64 = btoa(Array.from(file.bytes, byte => String.fromCharCode(byte)).join(''))
    const hash = await sha256Hex(file.bytes)
    artifacts.push({ name: file.filename, sha256: hash, size: file.bytes.length, original: { status: 'available', base64 } })
    carry[`${key}_b64`] = base64
    carry[`${key}_name`] = file.filename
    return hash
  }
  const record = (kind: string, sourceId: string, payload: Json, artifactHash: string, artifact: string, row: number) => {
    const key=canonicalJson([kind,sourceId]), occurrence=occurrences.get(key)??0
    occurrences.set(key,occurrence+1)
    records.push({ namespace, kind, sourceId:occurrence?`${sourceId}:duplicate:${occurrence}`:sourceId, payload, payloadHash: sha256(canonicalJson(payload)), artifactHash, location: { artifact, row } })
  }

  // Employees: departments and locations first, then people, then employment (managers exist before references).
  const employeesHash = await addArtifact(employees, 'employees')
  const savedReport = !rippling && /\.json$/i.test(employees.filename)
  const report = savedReport ? readBamboohrReport(employees.bytes, employees.filename) : null
  const sheet = report?.sheet ?? (rippling ? readCsv(employees.bytes, employees.filename) : await table(employees))
  insist(sheet.rows.length >= 1, 'employees_empty')
  const header = sheet.rows[0]
  const read = reader(header, rippling ? RIPPLING_COLUMNS : savedReport ? REPORT_ALIASES : ALIASES)
  const hasSplitName = read.has('firstName') && read.has('lastName')
  if (rippling) {
    const columns = header.map(name => name.trim().toLowerCase())
    const known = new Set(Object.values(RIPPLING_COLUMNS).flat())
    const recognized = header.map(normal).filter(name => known.has(name))
    insist(new Set(columns).size === columns.length && new Set(recognized).size === recognized.length, 'rippling_duplicate_headers')
    if (!read.has('id') || !(read.has('legalName') || hasSplitName || read.has('displayName')) || !read.has('hireDate') || !read.has('jobTitle')) {
      throw new WillowError('rippling_headers', 400, { found: header, needs: ['Employee ID', 'Employee or First Name and Last Name', 'Start Date', 'Title'] })
    }
  } else if ((!read.has('id') && !read.has('employeeNumber')) || !hasSplitName || !read.has('hireDate')) {
    throw new WillowError('employees_headers', 400, { found: header, needs: ['id or employeeNumber', 'firstName', 'lastName', 'hireDate'] })
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: employer.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now())
  const custom=await customImportSource(env,input,today)
  const headerKeys = header.map(name => name.toLowerCase())
  const mappedCustom = [...custom.columns].filter(([, name]) => headerKeys.includes(name.toLowerCase()))
  const nameColumns = new Set<number>()
  const mappedCustomKeys = new Set(mappedCustom.map(([key]) => key))
  const customMapping: Record<string, Json> = savedReport && mappedCustom.length ? {
    customMapping: mappedCustom,
    customEffectiveFrom: custom.carry.customEffectiveFrom,
    customDefinitionVersions: custom.definitions.filter(definition => mappedCustomKeys.has(definition.key)).map(definition => definition.definitionVersionId),
  } : {}
  const reportUnmapped = savedReport ? header.flatMap((name, index) =>
    Object.values(read.index).includes(index) || mappedCustom.some(([, column]) => column.toLowerCase() === headerKeys[index])
      ? [] : [{name, index}]) : []

  const rows = sheet.rows.slice(1).map((cells, index) => ({
    cells, row: index + 2, field: (name: string) => read.get(cells, name),
    payload: Object.fromEntries(header.flatMap((name, column) => report && !Object.hasOwn(report.data[index], name)
      ? [] : [[name || `column ${column + 1}`, cells[column] ?? '']])),
  }))
  const keyOf = (row: (typeof rows)[number]) => row.field('id') ? `id:${row.field('id')}` : !rippling && row.field('employeeNumber') ? `number:${row.field('employeeNumber')}` : ''
  const nameFields = ['legalName', 'firstName', 'lastName', 'displayName']
  const ripplingNameFields = (row: (typeof rows)[number]) => row.field('legalName') ? ['legalName']
    : row.field('firstName') && row.field('lastName') ? ['firstName', 'lastName'] : ['displayName']
  const nameOf = (row: (typeof rows)[number]) => {
    return (rippling ? ripplingNameFields(row) : ['firstName', 'lastName']).map(row.field).filter(Boolean).join(' ')
  }
  const ripplingRowError = (row: (typeof rows)[number], start: string) => {
    const end = row.field('terminationDate')
    const parsed = parseDate(end, order)
    if (row.cells.length !== header.length) return 'CSV row has a different number of cells than the header'
    if (!/^[a-z0-9_.-]{1,200}$/i.test(row.field('id'))) return 'invalid Employee ID'
    if (!nameOf(row)) return 'missing employee name'
    if (!row.field('jobTitle')) return 'missing Title'
    if (end && !parsed) return 'invalid End Date'
    if (parsed && parsed < start) return 'End Date is before Start Date'
    if (!end && /^(inactive|terminated|offboarded|former)$/i.test(row.field('status'))) return 'former employee needs an End Date'
    if (row.field('workEmail') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.field('workEmail'))) return 'invalid Work Email'
    return null
  }
  const recordUnits = (eligible: typeof rows) => {
    for (const kind of ['department', 'location']) {
      const units = new Map<string, string>()
      for (const row of eligible) {
        const name = row.field(kind)
        if (!name) continue
        const key = rippling ? name.toLowerCase() : name
        if (!units.has(key)) units.set(key, name)
      }
      for (const name of units.values()) record(kind, `${kind}:${name.toLowerCase()}`, { name }, employeesHash, employees.filename, 0)
    }
  }
  if (!rippling) recordUnits(rows.filter(row => parseDate(row.field('hireDate'), order)))
  const recordEmployee = (kind: string, row: (typeof rows)[number], options: Record<string, Json> = {}) => {
    record(kind, `${kind}:${keyOf(row) || `row-${row.row}`}`, {
      row: row.row, cells: row.payload, ...(savedReport ? { employeeSourceId: keyOf(row) } : {}), ...(rippling ? { provider: namespace } : {}), ...options,
    }, employeesHash, employees.filename, row.row)
  }
  // Index first occurrences, as the main employee import does for duplicates.
  const accepted = new Map<string, (typeof rows)[number]>()
  const sourceNumbers = new Map<string, Set<string>>()
  for (const row of rows) {
    const key = keyOf(row), number = row.field('employeeNumber')
    if (!key || accepted.has(key)) continue
    accepted.set(key, row)
    if (!number) continue
    const keys = sourceNumbers.get(number) ?? new Set<string>()
    keys.add(key)
    sourceNumbers.set(number, keys)
  }
  const employeeKey = (id?: string, number?: string) => {
    const keys = number ? sourceNumbers.get(number) : undefined
    const idKey = `id:${id}`
    const byId = id ? accepted.get(idKey) : undefined
    if (byId) {
      const reportedNumber = byId.field('employeeNumber')
      return number && (reportedNumber ? number !== reportedNumber : keys?.size) ? null : idKey
    }
    const numberKey = keys?.size === 1 ? [...keys][0] : null
    return id && numberKey && accepted.get(numberKey)!.field('id') ? null : numberKey
  }
  const managerNames = new Map<string, Set<string>>()
  for (const [key, row] of accepted) {
    const names = [nameOf(row)]
    if (row.field('preferredName')) names.push(`${row.field('preferredName')} ${row.field('lastName')}`)
    for (const name of names) {
      if (!name) continue
      const folded = name.toLowerCase(), matches = managerNames.get(folded) ?? new Set<string>()
      matches.add(key)
      managerNames.set(folded, matches)
    }
  }
  const historyManager = ({ supervisor, reportsTo }: HistoryRow['values']) => {
    const reference = supervisor || reportsTo
    if (!reference) return null
    const wanted = reference.split(',').map(part => part.trim()).reverse().join(' ').toLowerCase()
    const names = supervisor ? undefined : managerNames.get(wanted)
    return employeeKey(reference) ?? employeeKey(undefined, reference) ?? (names?.size === 1 ? [...names][0] : null)
  }
  const historyByEmployee = new Map<string, HistoryRow[]>()
  const historyRows = new Map<string, HistoryRow>()
  const historyAttention: Preview['attention'] = []
  const historyHashes = new Map<HistoryKind, string>()
  for (const kind of historyKinds) {
    const file = await kitFile(input, kind, true)
    insist(!rippling || !file, 'rippling_employee_report_only')
    if (!file) continue
    historyHashes.set(kind, await addArtifact(file, kind))
    const history = readHistory(file, kind, employeeKey, value => parseDate(value, order))
    if (history.unmapped.length) historyAttention.push({ location: file.filename, reason: `Unmapped columns: ${history.unmapped.join(', ')}` })
    for (const row of history.rows) {
      historyRows.set(`${kind}:${row.location.row}`, row)
      if (!row.key) continue
      const group = historyByEmployee.get(row.key) ?? []
      group.push(row)
      historyByEmployee.set(row.key, group)
    }
  }
  if (!rippling) {
    for (const row of rows) recordEmployee('person', row, customMapping)
    for (const row of rows) {
      const history = historyByEmployee.get(keyOf(row))
      const managers = history?.filter(row => row.kind === 'jobHistory').map(row => historyManager(row.values)).filter((id): id is string => id !== null)
      recordEmployee('employment', row, {
        ...(history?.length ? { historyRows: historyFingerprint(history) } : {}),
        ...(managers?.length ? { historyManagerIds: [...new Set(managers)].sort() } : {}),
        ...(savedReport && scheduleId ? { scheduleId } : {}),
      })
    }
  }
  for (const row of historyRows.values()) {
    const manager = row.kind === 'jobHistory' ? historyManager(row.values) : null
    record(row.kind, row.sourceId, { cells: row.cells, ...(row.extraCells.length ? { extraCells: row.extraCells } : {}),
      ...(row.key ? { employeeSourceId: row.key } : {}),
      ...(manager ? { historyManagerIds: [manager] } : {}) }, historyHashes.get(row.kind)!, row.location.artifact, row.location.row)
  }

  let balanceRead: ReturnType<typeof reader> | null = null
  if (balances) {
    const hash = await addArtifact(balances, 'balances')
    const balanceSheet = await table(balances)
    insist(balanceSheet.rows.length >= 1, 'balances_empty')
    balanceRead = reader(balanceSheet.rows[0])
    if ((!balanceRead.has('id') && !balanceRead.has('employeeNumber')) || !balanceRead.has('timeOffType') || !balanceRead.has('balance') || !balanceRead.has('asOf')) throw new WillowError('balances_headers', 400, { found: balanceSheet.rows[0], needs: ['id or employeeNumber', 'timeOffType', 'balance', 'units', 'asOf'] })
    balanceSheet.rows.slice(1).forEach((cells, index) => record('balance', `balance:${index + 2}`, { row: index + 2, cells: Object.fromEntries(balanceSheet.rows[0].map((header, column) => [header, cells[column] ?? ''])) }, hash, balances.filename, index + 2))
  }
  const files = new Map<string, Uint8Array>(), hashes = new Map<string, string>()
  if (documents) {
    const hash = await addArtifact(documents, 'documents')
    const entries = await unzip(documents.bytes)
    const manifestEntry = [...entries.keys()].find(name => /(^|\/)manifest\.csv$/i.test(name))
    insist(manifestEntry, 'documents_manifest_missing')
    const manifest = readCsv(await entries.get(manifestEntry)!(), manifestEntry)
    const root = manifestEntry.slice(0, manifestEntry.length - 'manifest.csv'.length)
    for (const [name, open] of entries) if (name !== manifestEntry && !name.endsWith('/')) {
      const bytes = await open()
      files.set(name.slice(root.length), bytes)
      hashes.set(name.slice(root.length), await sha256Hex(bytes))
    }
    manifest.rows.slice(1).forEach((cells, index) => record('document', `document:${index + 2}`, { row: index + 2, manifest: manifestEntry, cells: Object.fromEntries(manifest.rows[0].map((header, column) => [header, cells[column] ?? ''])) }, hash, documents.filename, index + 2))
  }

  // PEOPLE-003: record tables as one CSV per table (tables/<key>.csv inside a ZIP, such as Willow's own records bundle, or a single <key>.csv).
  if (tableFile) {
    const hash = await addArtifact(tableFile, 'tables')
    const sheets: { key: string; name: string; sheet: Table }[] = []
    if (tableFile.bytes[0] === 0x50 && tableFile.bytes[1] === 0x4b) {
      for (const [name, open] of await unzip(tableFile.bytes)) {
        const key = name.match(/(?:^|\/)tables\/([a-z][a-z0-9_]{0,63})\.csv$/)?.[1]
        if (key) sheets.push({ key, name, sheet: readCsv(await open(), name) })
      }
    } else {
      const key = tableFile.filename.match(/^([a-z][a-z0-9_]{0,63})\.csv$/i)?.[1]?.toLowerCase()
      insist(key, 'tables_file_name')
      sheets.push({ key, name: tableFile.filename, sheet: readCsv(tableFile.bytes, tableFile.filename) })
    }
    insist(sheets.length, 'tables_empty')
    for (const { key, name, sheet } of sheets) sheet.rows.slice(1).forEach((cells, index) => record('record', `record:${key}:${name}:${index + 2}`, { table: key, row: index + 2, cells: Object.fromEntries(sheet.rows[0].map((header, column) => [header, cells[column] ?? ''])) }, hash, name, index + 2))
  }
  const knownTables = await recordTables(env), tableList = new Map<string, { person: string; table: string; rows: number }>(), primaries = new Set<string>()

  // What already exists in Willow: native people (duplicate conflicts), earlier imports, settings to map onto.
  const existingPeople = await all(env, 'SELECT id, legal_name, work_email, employee_number, origin FROM wl_people')
  type UnitKind = 'department' | 'location'
  const loadUnits = async (kind: UnitKind) => new Map(
    (await all<{ id: string; name: string; origin: string }>(env, `SELECT id, name, origin FROM wl_${kind}s ORDER BY origin, id`))
      .map(row => [row.name.toLowerCase(), row]),
  )
  const units = { department: await loadUnits('department'), location: await loadUnits('location') }
  const unavailableUnit = (kind: UnitKind, name: string) => {
    const unit = units[kind].get(name.toLowerCase())
    return unit && unit.id !== targetIds[kind](name) ? unit : null
  }
  const policies = await all(env, "SELECT p.id, p.name, (SELECT v.id FROM wl_policy_versions v WHERE v.policy_id = p.id AND v.status = 'approved' ORDER BY v.version DESC LIMIT 1) AS version FROM wl_leave_policies p")
  const categories = new Map((await all(env, 'SELECT id, name FROM wl_doc_categories')).map(row => [row.name.toLowerCase(), row.id]))
  const claimed = new Map((await all(env, "SELECT p.target_kind, p.target_id, p.record_json FROM ik_provenance p JOIN ik_jobs j ON j.id = p.job_id WHERE p.destination = ? AND p.reversed = 0 AND j.namespace = ?", destination, namespace)).map(row => [`${row.target_kind}:${row.target_id}`, JSON.parse(row.record_json).sourceIdentity as string]))
  const priorHistory = new Map<string, { effective: string; reason: string }[]>()
  for (const row of await all<{ period_id: string; effective_from: string; reason: string }>(env,
    "SELECT period_id, effective_from, reason FROM wl_terms WHERE origin = 'import' AND reason IN (?, ?, ?)", ...Object.values(HISTORY_REASON))) {
    const dates = priorHistory.get(row.period_id) ?? []
    dates.push({ effective: row.effective_from, reason: row.reason })
    priorHistory.set(row.period_id, dates)
  }

  const emails = new Map<string, number>(), numbers = new Map<string, number>(), periodOf = new Map<string, string>(), personOf = new Map<string, string>()
  const rejected: Preview['rejected'] = [], attention: Preview['attention'] = [...historyAttention], unknowns = new Map<string, Set<string>>()
  const people = { active: 0, former: 0, upcoming: 0 }, balanceList: Preview['balances'] = [], documentList: Preview['documents'] = []
  const historyList: (Preview['history'][number] & { employeeSourceId: string })[] = []
  const create = { departments: [] as string[], locations: [] as string[] }
  const at = ({ location }: Pick<SourceRecord, 'location'>) => `${location.artifact} row ${location.row}`
  const reject = (source: SourceRecord, reason: string) => { rejected.push({ location: at(source), reason }); return { effects: [], rejection: reason } }
  const unknown = (person: string, field: string) => { if (!unknowns.has(person)) unknowns.set(person, new Set()); unknowns.get(person)!.add(field) }
  /** An earlier import's target from a different source row is never overwritten. */
  const conflict = (kind: string, id: string, source: SourceRecord) => { const owner = claimed.get(`${kind}:${id}`); return owner !== undefined && owner !== sourceIdentity(destination, namespace, source.kind, source.sourceId) }
  const effect = (targetKind: string, targetId: string, value: Record<string, Json>): TargetEffect => ({ targetKind, targetId, value })

  const managerKey = (row: (typeof rows)[number]) => {
    if (rippling) {
      const managerRow = rows[(emails.get(row.field('managerEmail').toLowerCase()) ?? 0) - 2]
      return managerRow ? keyOf(managerRow) : null
    }
    if (row.field('supervisorEId')) return personOf.has(`id:${row.field('supervisorEId')}`) ? `id:${row.field('supervisorEId')}` : null
    const name = row.field('reportsTo')
    if (!name) return null
    const wanted = name.includes(',') ? name.split(',').map(part => part.trim()).reverse().join(' ').toLowerCase() : name.toLowerCase()
    const matches = managerNames.get(wanted)
    if (matches?.size !== 1) return null
    const [key] = matches
    return personOf.has(key) ? key : null
  }
  const historyJob = (row: HistoryRow): ImportedJob | null => {
    const { jobTitle, department, location, supervisor, reportsTo } = row.values
    if (!jobTitle) return null
    const manager = historyManager(row.values)
    const managerPersonId = manager ? personOf.get(manager) ?? null : null
    if ((supervisor || reportsTo) && !managerPersonId) attention.push({ location: at(row), reason: 'manager does not match an unambiguous employee in this export; set it in Willow' })
    const historyUnit = (kind: UnitKind, name: string) => {
      if (!name) return null
      const existing = unavailableUnit(kind, name)
      if (!existing) return targetIds[kind](name)
      if (existing.origin === 'native') return existing.id
      attention.push({ location: at(row), reason: `${kind} "${name}" belongs to another import source; set it in Willow` })
      return null
    }
    return {
      jobTitle,
      departmentId: historyUnit('department', department),
      locationId: historyUnit('location', location),
      managerPersonId,
    }
  }

  const mapping: ImportMapping = {
    version: mappingVersion,
    map(source) {
      const payload = source.payload as any
      if (source.kind === 'sourceNotice') return { effects: [], unmapped: payload.reasons.map((reason: string) => ({ reason })) }
      if (source.kind === 'department' || source.kind === 'location') {
        const name = payload.name as string
        const kind = source.kind
        const existing = unavailableUnit(kind, name)
        if (existing) return { effects: [], unmapped: [{ reason: existing.origin === 'native'
          ? `uses the existing Willow ${kind} ${name}` : `${kind} "${name}" belongs to another import source` }] }
        const id = targetIds[kind](name)
        if (conflict(kind, id, source)) return { effects: [], unmapped: [{ reason: 'already imported earlier' }] }
        create[kind === 'department' ? 'departments' : 'locations'].push(name)
        return { effects: [effect(kind, id, kind === 'department' ? { name } : { name, timezone: employer.timezone })] }
      }
      if (source.kind === 'person' || source.kind === 'employment') {
        const row = rows[payload.row - 2]!
        const key = keyOf(row), label = nameOf(row) || `row ${row.row}`
        if (!key) return reject(source, rippling ? 'missing Employee ID' : 'no stable identifier (id or employeeNumber)')
        if (accepted.get(key) !== row) return reject(source, `duplicate of row ${accepted.get(key)!.row} (same ${key.startsWith('id:') ? 'id' : 'employee number'})`)
        const start = parseDate(row.field('hireDate'), order)
        if (!start) return reject(source, `missing or unreadable ${rippling ? 'Start Date' : 'hireDate'} "${row.field('hireDate')}"; the whole employee row is rejected`)
        const personId = targetIds.person(key)
        const workEmail = row.field('workEmail').toLowerCase() || null
        if (source.kind === 'person') {
          if (rippling) {
            const error = ripplingRowError(row, start)
            if (error) return reject(source, error)
          } else if (!row.field('firstName') || !row.field('lastName')) return reject(source, 'missing firstName or lastName')
          const number = row.field('employeeNumber')
          if ((rippling || savedReport) && number && numbers.has(number)) return reject(source, `employee number also used by row ${numbers.get(number)}`)
          if (workEmail && emails.has(workEmail)) return reject(source, `work email also used by row ${emails.get(workEmail)}`)
          const existing = existingPeople.find(person => person.id !== personId && ((workEmail && person.work_email === workEmail) || (row.field('employeeNumber') && person.employee_number === row.field('employeeNumber'))))
          if (existing) return reject(source, `already in Willow as ${existing.legal_name} (same ${existing.work_email === workEmail ? 'work email' : 'employee number'}): resolve before importing this row`)
          if (conflict('person', personId, source)) return reject(source, 'already imported earlier with different values; edit the person in Willow instead')
          let customValue:Record<string,string>
          try { customValue=custom.forPerson(personId,payload.cells,source.payloadHash) } catch(error) { if(error instanceof WillowError) return reject(source,`custom field: ${error.code}`); throw error }
          if (rippling) {
            const fields = ripplingNameFields(row)
            for (const field of fields) nameColumns.add(read.index[field])
            const alternate = nameFields.filter(field => !fields.includes(field) && row.field(field)
              && !mappedCustom.some(([, name]) => name.toLowerCase() === headerKeys[read.index[field]]))
            if (alternate.length) attention.push({ location: at(source), reason: `Alternate name columns kept in the original only: ${alternate.map(field => header[read.index[field]]).join(', ')}` })
          }
          const omitted = reportUnmapped.filter(({ index }) => row.cells[index] !== '')
          if (omitted.length) attention.push({ location: at(source), sourceId: source.sourceId,
            reason: `No Willow field mapping; retained in the original only: ${omitted.map(({ name }) => name).join(', ')}` })
          if (workEmail) emails.set(workEmail, row.row)
          if (number) numbers.set(number, row.row)
          personOf.set(key, personId)
          const dob = row.field('dateOfBirth') ? parseDate(row.field('dateOfBirth'), order) : null
          if (row.field('dateOfBirth') && !dob) attention.push({ location: at(source), reason: `unreadable date of birth "${row.field('dateOfBirth')}"; left empty` })
          const address = row.field('homeAddress') || [row.field('address1'), row.field('address2'), row.field('city'), row.field('state'), row.field('zipcode'), row.field('country')].filter(Boolean).join(', ') || null
          for (const [field, value] of [['work email', workEmail], ['personal email', row.field('homeEmail')], ['phone', row.field('mobilePhone')], ['address', address], ['date of birth', dob]] as const) if (!value) unknown(label, field)
          return { effects: [effect('person', personId, { ...customValue, legalName: nameOf(row), preferredName: row.field('preferredName') || null, workEmail, employeeNumber: row.field('employeeNumber') || null, private: { personal_email: row.field('homeEmail').toLowerCase() || null, phone: row.field('mobilePhone') || null, address, date_of_birth: dob, emergency_contact: null } })] }
        }
        // Employment: one period from hireDate, with an end date when terminated.
        if (!personOf.has(key)) return reject(source, 'the person row was not imported')
        const end = row.field('terminationDate') ? parseDate(row.field('terminationDate'), order) : null
        if (row.field('terminationDate') && !end) return reject(source, `unreadable terminationDate "${row.field('terminationDate')}"`)
        if (end && end < start) return reject(source, 'terminationDate is before hireDate')
        if (!end && /^inactive$/i.test(row.field('status'))) return reject(source, 'inactive in BambooHR without a terminationDate: add the date there or record the leaver in Willow')
        const sources = historyByEmployee.get(key) ?? []
        const hasJobHistory = sources.some(row => row.kind === 'jobHistory')
        const hasPayHistory = sources.some(row => row.kind === 'compensationHistory')
        const jobs = historyEvents(sources, 'jobHistory', start, end, historyJob, 'missing jobTitle')
        const payChanges = historyEvents(sources, 'compensationHistory', start, end,
          row => historyPay(row.values, employer.currency), 'pay must have a valid currency and a nonnegative yearly salary or hourly rate')
        if (!row.field('jobTitle') && !jobs.size) return reject(source, rippling ? 'missing Title' : 'missing jobTitle and no usable job history')
        const periodId = targetIds.period(key, start)
        if (conflict('period', periodId, source)) return reject(source, 'already imported earlier with different values; record changes in Willow instead')
        if (priorHistory.get(periodId)?.some(({ effective, reason }) =>
          (reason !== HISTORY_REASON.compensationHistory && !jobs.has(effective)) ||
          (reason !== HISTORY_REASON.jobHistory && !payChanges.has(effective)))) {
          return reject(source, 'this replacement omits previously imported job or compensation dates; include the full history for this person')
        }
        periodOf.set(key, periodId)
        const status = end && end < today ? 'former' : start > today ? 'upcoming' : 'active'
        people[status]++
        const typeText = row.field('employmentStatus').toLowerCase()
        const type = rippling
          ? ripplingEmploymentTypes.get(typeText.replace(/[-_]+/g, ' ').replace(/ employee$/, '').trim()) ?? 'unknown'
          : /full/.test(typeText) ? 'full_time' : /part/.test(typeText) ? 'part_time' : /casual/.test(typeText) ? 'casual' : /contract|fixed|temp/.test(typeText) ? 'fixed_term' : 'unknown'
        if (type === 'unknown') unknown(label, `employment type ("${row.field('employmentStatus') || 'blank'}")`)
        const resolveUnit = (kind: UnitKind) => {
          const name = row.field(kind)
          if (name) {
            const existing = unavailableUnit(kind, name)
            if (!existing) return targetIds[kind](name)
            if (existing.origin === 'native') return existing.id
            attention.push({ location: at(source), reason: `${kind} "${name}" belongs to another import source; set it in Willow` })
          }
          if (!hasJobHistory) unknown(label, kind)
          return null
        }
        const departmentId = resolveUnit('department'), locationId = resolveUnit('location')
        const manager = managerKey(row)
        const managerReference = row.field('managerEmail') || row.field('supervisorEId') || row.field('reportsTo')
        if (!hasJobHistory && managerReference && !manager) attention.push({ location: at(source), sourceId: source.sourceId, reason: `manager "${managerReference}" has no accepted row in this export; set it in Willow` })
        if (!hasJobHistory && !manager) unknown(label, 'manager')
        if (!scheduleId) unknown(label, 'working schedule')
        const rate = row.field('payRate'), typeOfPay = row.field('payType')
        let pay: ImportedPay = { basis: 'unknown', amountCents: null, currency: employer.currency }
        if (!hasPayHistory) {
          const imported = historyPay({ rate, type: typeOfPay, paidPer: row.field('paidPer'), currency: row.field('currency') }, employer.currency)
          if (imported) pay = imported
          else if (rate || typeOfPay) attention.push({ location: at(source), sourceId: source.sourceId,
            reason: 'Pay requires a nonnegative annual salary or hourly rate with an unambiguous currency.' })
          else unknown(label, 'pay')
        }
        if (savedReport && (hasJobHistory || hasPayHistory)) {
          const fields = [...(hasJobHistory ? ['jobTitle', 'department', 'location', 'supervisorEId', 'reportsTo'] : []),
            ...(hasPayHistory ? ['payRate', 'payType', 'paidPer', 'currency'] : [])]
            .filter(field => row.field(field)).map(field => header[read.index[field]])
          if (fields.length) attention.push({ location: at(source), sourceId: source.sourceId,
            reason: `Dated history supplies the native versions. Snapshot fields retained separately in the original: ${fields.join(', ')}` })
        }
        if (hasJobHistory && !jobs.has(start)) unknown(label, jobs.size ? 'job details before the first job history date' : 'job details (no valid history rows)')
        if (hasPayHistory && !payChanges.has(start)) unknown(label, payChanges.size ? 'pay before the first compensation history date' : 'pay (no valid history rows)')
        const reportJob = { jobTitle: row.field('jobTitle'), departmentId, locationId, managerPersonId: manager ? targetIds.person(manager) : null }
        // Leave the initial snapshot unknown where this person has a history
        // file. The employee report cannot date those fields before the file.
        const job = hasJobHistory ? { jobTitle: 'Unknown', departmentId: null, locationId: null, managerPersonId: null } : reportJob
        const [initial, ...history] = historyTimeline(periodId, start, scheduleId, job, pay, jobs, payChanges)
        const { effectiveFrom: _effective, basis, amountCents, currency: initialCurrency, ...terms } = initial
        return { effects: [effect('period', periodId, {
          person: personOf.get(key)!, startDate: start, endDate: end, endReason: end ? (rippling ? 'End date imported from Rippling' : 'Ended before the move to Willow (from BambooHR)') : null, employmentType: type, payrollId: null,
          terms: rippling ? { ...terms, reason: `Imported from ${provider}` } : terms, pay: { basis, amountCents, currency: initialCurrency }, ...(history.length ? { history } : {}),
        })] }
      }
      if (source.kind === 'jobHistory' || source.kind === 'compensationHistory') {
        const row = historyRows.get(`${source.kind}:${source.location.row}`)!
        if (row.error) return reject(source, row.error)
        if (!row.key) return reject(source, 'employee ID or number does not match an unambiguous employee report row')
        if (!periodOf.has(row.key)) return reject(source, 'no imported employment for this row')
        if (row.duplicate) {
          attention.push({ location: at(source), reason: 'repeated history row; one version will be imported' })
          return { effects: [], unmapped: [{ reason: 'Repeated history row' }] }
        }
        historyList.push({ person: nameOf(accepted.get(row.key)!), date: row.date!, kind: HISTORY_FILES[row.kind], employeeSourceId: row.key,
          ...(row.kind === 'jobHistory' ? { jobTitle: row.values.jobTitle } : { pay: historyPay(row.values, employer.currency)! }) })
        return { effects: [], unmapped: [{ reason: INCLUDED_HISTORY }] }
      }
      const cells = payload.cells as Record<string, string>
      const cellHeaders = Object.keys(cells), values = Object.values(cells), get = (field: string) => reader(cellHeaders).get(values, field)
      const key = get('id') ? `id:${get('id')}` : get('employeeNumber') ? `number:${get('employeeNumber')}` : ''
      const owner = accepted.get(key), label = owner ? nameOf(owner) : key || `row ${source.location.row}`
      if (source.kind === 'balance') {
        if (!owner || !periodOf.has(key)) return reject(source, `no imported employment for ${key || 'this row'}`)
        const type = get('timeOffType'), units = (get('units') || 'hours').toLowerCase()
        if (!/^hours?$/.test(units)) return reject(source, `balance for ${label} is in ${units}; Willow counts hours: convert with their schedule and re-export`)
        if (!/^-?\d+(\.\d+)?$/.test(get('balance'))) return reject(source, `unreadable balance "${get('balance')}"`)
        const asOf = parseDate(get('asOf'), order)
        if (!asOf) return reject(source, 'missing or unreadable asOf (the cutover date)')
        const mapped = input.text(`map_${normal(type)}`, { optional: true, max: 100 })
        const policy = policies.find(candidate => mapped ? candidate.id === mapped : candidate.name.toLowerCase() === type.toLowerCase())
        if (mapped) carry[`map_${normal(type)}`] = mapped
        if (!policy) return reject(source, `no Willow leave policy for "${type}": create and approve it, or map it`)
        if (!policy.version) return reject(source, `the Willow policy ${policy.name} has no approved version yet`)
        const id = targetIds.account(key, type)
        if (conflict('account', id, source)) return reject(source, 'already imported earlier with a different balance')
        const minutes = Math.round(Number(get('balance')) * 60)
        balanceList.push({ person: label, type, hours: (minutes / 60).toFixed(2), asOf, policy: policy.name })
        return { effects: [effect('account', id, { period: periodOf.get(key)!, policy: policy.id, policyVersion: policy.version, cutoverDate: asOf, openingMinutes: minutes, openingNote: `BambooHR ${type} balance at ${asOf}`, openingStatus: 'proposed', accruedThrough: asOf })] }
      }
      if (source.kind === 'record') {
        // Willow's own export names the person by employeeNumber; a BambooHR id column also works.
        const ownerKey = get('id') ? `id:${get('id')}` : cells.employeeNumber ? `number:${cells.employeeNumber}` : ''
        const person = [...accepted].find(([candidate, row]) => candidate === ownerKey || (cells.employeeNumber && row.field('employeeNumber') === cells.employeeNumber))
        if (!person || !personOf.has(person[0])) return reject(source, `no imported person for ${ownerKey || 'this row'}`)
        const table = knownTables.find(item => item.key === payload.table)
        if (!table || table.current.retired) return reject(source, `no Willow record table "${payload.table}": define it first`)
        let values
        try { values = validateRowValues(table.current.columns, Object.fromEntries(table.current.columns.map(column => [column.key, cells[column.key] ?? '']))) }
        catch (error) { if (error instanceof WillowError) return reject(source, `${table.key}: ${error.code}`); throw error }
        if (table.id === CONTACTS && values.primary === true) {
          if (primaries.has(person[0])) return reject(source, 'a second primary emergency contact for this person')
          primaries.add(person[0])
        }
        const effectiveFrom = cells.effectiveFrom ? parseDate(cells.effectiveFrom, order) : today
        if (!effectiveFrom) return reject(source, `unreadable effectiveFrom "${cells.effectiveFrom}"`)
        const id = targetIds.record(person[0], table.key, cells.row_id || String(payload.row))
        if (conflict('record', id, source)) return reject(source, 'already imported earlier')
        const label = nameOf(person[1]), listed = tableList.get(`${label}:${table.key}`) ?? { person: label, table: table.current.label, rows: 0 }
        listed.rows++
        tableList.set(`${label}:${table.key}`, listed)
        return { effects: [effect('record', id, { person: personOf.get(person[0])!, table: table.id, version: { id: hex(`${id}:v1`), tableVersion: table.current.id, effectiveFrom, values: canonicalJson(values) } })] }
      }
      // Document manifest row.
      if (!owner || !personOf.has(key)) return reject(source, `no imported person for ${key || 'this row'}`)
      const fileName = get('file'), bytes = files.get(fileName)
      if (!bytes) return reject(source, `file "${fileName}" is not in the ZIP`)
      const category = categories.get(get('category').toLowerCase())
      if (!category) return reject(source, `no Willow document category named "${get('category')}": create it first`)
      const id = targetIds.document(key, fileName)
      if (conflict('document', id, source)) return reject(source, 'already imported earlier')
      documentList.push({ person: label, title: get('title') || fileName, category: get('category') })
      return { effects: [effect('document', id, { person: personOf.get(key)!, category, title: get('title') || fileName, version: { id: hex(`${id}:v1`), filename: fileName.split('/').pop()!, mediaType: sniff(bytes), size: bytes.length, sha256: hashes.get(fileName)! } })] }
    },
  }
  const mapped = new Map<string, MappingResult>()
  const mappingKey = (source: SourceRecord) => canonicalJson([source.kind, source.sourceId, source.payloadHash])
  if (rippling) {
    // Draft people first so rejected rows contribute no department or location.
    // The persisted order still creates organization units before employment.
    const customOptions: Record<string, Json> = mappedCustom.length ? { customMapping: mappedCustom, customEffectiveFrom: custom.carry.customEffectiveFrom } : {}
    for (const row of rows) recordEmployee('person', row, customOptions)
    const employees = records
    for (const source of employees) mapped.set(mappingKey(source), mapping.map(source))
    records = []
    recordUnits(rows.filter(row => accepted.get(keyOf(row)) === row && personOf.has(keyOf(row))))
    records = records.concat(employees)
    // The reviewed employment can change when another row supplies its manager,
    // even if this employee's own CSV cells have not changed.
    for (const row of rows) recordEmployee('employment', row, {
      ...(row.field('managerEmail') ? { manager: managerKey(row) } : {}),
      ...(scheduleId ? { scheduleId } : {}),
    })
  }
  // Keep partial-field explanations as separate, zero-write source records.
  // Base carries these through unchanged catch-ups independently of native targets.
  for (const source of records) {
    // A previously missing supervisor may arrive in a later export even when
    // this worker's own row is byte-for-byte identical.
    if (savedReport && source.kind === 'employment') {
      const payload = source.payload as { row: number; manager?: string | null }
      const row = rows[payload.row - 2]
      if (row.field('supervisorEId') || row.field('reportsTo')) {
        payload.manager = managerKey(row)
        source.payloadHash = sha256(canonicalJson(payload))
      }
    }
    const key = mappingKey(source)
    if (mapped.has(key)) continue
    const before = attention.length
    const result = mapping.map(source)
    if (savedReport && result.effects.length && attention.length > before) {
      const reasons = attention.slice(before).filter(item => item.location === at(source)).map(item => item.reason)
      if (reasons.length) {
        const payload = source.payload as { employeeSourceId: string }
        record('sourceNotice', source.sourceId, { employeeSourceId: payload.employeeSourceId, reasons },
          source.artifactHash, source.location.artifact, source.location.row!)
      }
    }
    mapped.set(key, result)
  }
  // Create lookups only for accepted job rows. Apply their effects before
  // periods so every dated version can reference the new department/location.
  const lookupStart = records.length
  const knownNames = { department: new Set(records.filter(row => row.kind === 'department').map(row => row.sourceId.slice('department:'.length))), location: new Set(records.filter(row => row.kind === 'location').map(row => row.sourceId.slice('location:'.length))) }
  for (const row of historyRows.values()) {
    if (row.kind !== 'jobHistory' || !row.key || !periodOf.has(row.key) || row.error || row.duplicate) continue
    for (const kind of ['department', 'location'] as const) {
      const name = row.values[kind], key = name?.toLowerCase()
      if (!key || knownNames[kind].has(key)) continue
      knownNames[kind].add(key)
      record(kind, `${kind}:${key}`, { name }, historyHashes.get(row.kind)!, row.location.artifact, row.location.row)
    }
  }
  const historyLookups = records.splice(lookupStart)
  for (const source of historyLookups) mapped.set(mappingKey(source), mapping.map(source))
  const entries = [...mapped.values()]
  await validateImportedOrganization(env, entries)
  const preview = {
    fingerprint: '', counts: {}, people, create, rejected, attention, balances: balanceList, documents: documentList, tables: [...tableList.values()],
    history: historyList.sort((a, b) => a.person.localeCompare(b.person) || a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind)),
    unknowns: [...unknowns].map(([person, missing]) => ({ person, missing: [...missing] })),
    gaps: rippling ? [
      'This employee report contains one snapshot per worker. Review Start Date and End Date before using it as employment history.',
      'Pay, payroll identifiers, leave balances, documents, job history and lifecycle work need a separate move-in.',
      ...(read.has('status') ? [`${header[read.index.status]} is retained in the original. Willow derives employment status from the dates.`] : []),
      ...header.flatMap((name, index) => nameColumns.has(index)
        || Object.entries(read.index).some(([field, column]) => !nameFields.includes(field) && column === index)
        || mappedCustom.some(([, column]) => column.toLowerCase() === headerKeys[index])
        ? [] : [`Unmapped column: ${name || `(unnamed column ${index + 1})`}`]),
    ] : [
      'BambooHR reports leave out fields the exporting user cannot see; check that every column you need is present.',
      ...(savedReport ? ['Report totals reflect its filters. Include former employees and verify the roster in BambooHR.', 'Employment status does not establish sign-in access. This report does not carry accounts, permissions or invitations.'] : []),
      ...(people.former === 0 ? ['No former employees are in this export. BambooHR reports default to active employees: include inactive employees to keep their history.'] : []),
      ...(balances ? [] : ['No time-off balance file: open leave accounts and enter signed-off opening balances in Willow.']),
      'Opening balances are proposals until a leave manager signs each one off at its cutover date.',
      'Working schedules and payroll identifiers are not part of these BambooHR fields; set them in Willow.',
      ...(savedReport && create.locations.length ? ['New locations use the employer time zone. Review each location before using it for local schedules.'] : []),
      ...(tableFile ? [] : ['No record-table file: emergency contacts, education, certifications, assets and custom tables can be added in Willow or imported as tables/<key>.csv.']),
      'Keep BambooHR read-only until Willow has produced one reconciled payroll handoff.',
    ],
    carry:{...carry,...custom.carry},
  } satisfies Preview
  // Only mapped native documents need loose FILES bytes. Unmapped ZIP entries
  // remain in the opaque retained original, which Base withdraws on erasure.
  const documentHashes = new Set(entries.flatMap(entry => entry.effects ?? []).filter(effect => effect.targetKind === 'document').map(effect => (effect.value as { version: { sha256: string } }).version.sha256))
  const mappedFiles = new Map([...files].filter(([name]) => documentHashes.has(hashes.get(name)!)))
  return { records: [...historyLookups, ...records], preview, files: mappedFiles, hashes, mapping: { version: mappingVersion, map(source: SourceRecord): MappingResult {
    // Base may remove credentials while reading; never recover their original values from this parser cache.
    return mapped.get(mappingKey(source)) ?? { effects: [], rejection: 'Source changed during credential screening; review a clean export.' }
  } } }

}

/** Import authority is checked in SQL on every batch: an active session of the owner or of a member holding people.manage. */
function importContext(env: Bindings, actor: Actor): D1ImportContext {
  const predicate = () => ({ sql: `EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id = s.operator_id WHERE s.id = ? AND s.revoked_at IS NULL AND s.expires_at > CAST(strftime('%s','now') AS INTEGER) * 1000 AND o.version = s.operator_version AND o.status = 'active'
    AND (o.role = 'owner' OR EXISTS(SELECT 1 FROM wl_members m JOIN wl_effective_permissions p ON p.member_id = m.id WHERE m.email = lower(o.email) AND m.status = 'active' AND p.permission = 'people.manage')))`, params: [actor.sessionId] })
  return { destination, namespace: legacyNamespace, mappingVersion: legacyVersion, storage: { database: env.DB as never, targets: willowTargets }, authorization: { principalId: actor.id, predicate }, batchSize: 25 }
}

/** Every imported entity that has since been edited or built on: undo is refused until each is reversed in Willow. */
export async function undoBlockers(env: Bindings, jobId: string, actor: Actor | null) {
  const rows = await all(env, 'SELECT target_kind, target_id, record_json FROM ik_provenance WHERE job_id = ? AND reversed = 0', jobId)
  const blockers: { kind: string; target: string; reason: string; label?: string; href?: string }[] = []
  for (const row of rows) {
    const recorded = JSON.parse(row.record_json)
    const current = await KINDS[row.target_kind].read(env.DB as never, row.target_id)
    const reason = !current ? 'removed since import' : 'dependents' in current.value ? `${current.value.dependents} later record(s) depend on it`
      : current.revision !== recorded.appliedRevision || sha256(canonicalJson(current.value as Json)) !== recorded.valueHash ? 'edited since import' : null
    if (reason) {
      const {permanentReason,...label} = await undoTargetLabel(env,row.target_kind,row.target_id,actor)
      blockers.push({ kind: row.target_kind, target: row.target_id, reason: permanentReason ?? reason, ...label })
    }
  }
  return blockers
}

export async function undoLegacyImport(env: Bindings, actor: Actor, job: string) {
  insist(actor.owner, 'owner_required', 403)
  const prior=await one<{principal_id:string;state:string}>(env, "SELECT principal_id,state FROM ik_jobs WHERE id = ? AND namespace = 'bamboohr'", job)
  insist(prior, 'legacy_import_not_found', 404)
  const blockers = await undoBlockers(env, job, actor)
  insist(!blockers.length, 'undo_blocked', 409, { blockers })
  const context=importContext(env,actor)
  const reverse=['queued','applying','failed','rolling_back','rolled_back'].includes(prior.state)?rollbackD1Import:undoD1Import
  const result = await reverse(job, {...context,authorization:{...context.authorization,principalId:prior.principal_id}})
  await commit(env, [], { actor: actor.id, action: 'import.undo', subject: job, detail: { state: result.state } })
  return { job, state: result.state }
}

export async function importJobs(env: Bindings, actor: Actor) {
  requirePermission(actor, 'people.manage')
  // Listing is shared with people managers; plans, originals and mutations stay
  // behind import-kit's creator-bound context. Read only this kit's summary.
  const jobs = await all<{ id: string; at: number; detail: string; state: string; total: number }>(env,
    `SELECT j.id, a.at, a.detail, j.state, j.total FROM wl_audit a JOIN ik_jobs j ON j.id = a.subject
     WHERE a.action = 'import.apply' AND j.destination = ? AND j.namespace = ? AND j.mapping_version = ?
     ORDER BY a.at DESC`, destination, legacyNamespace, legacyVersion)
  const result: {id:string;source:string;planId?:string;fingerprint?:string;caption?:string;appliedAt:number;state:string;counts:any;effects:number;blockers:Awaited<ReturnType<typeof undoBlockers>>}[] = []
  for (const job of jobs) {
    result.push({ id: job.id, source: legacyNamespace, appliedAt: job.at, state: job.state, counts: JSON.parse(job.detail).counts, effects: job.total, blockers: job.state === 'completed' ? await undoBlockers(env, job.id, actor) : [] })
  }
  const totals=new Map((await all<{id:string;total:number}>(env,'SELECT id,total FROM ik_jobs')).map(row=>[row.id,row.total]))
  if (actor.owner) for (const item of await doorHistory(env, actor)) {
    const blockers = item.state === 'completed' ? await undoBlockers(env, item.jobId, actor) : []
    const fence = await one<{ receipt_id: string }>(env, 'SELECT receipt_id FROM wl_import_erasure_fences WHERE job_id=?', item.jobId)
    if (fence) blockers.push({ kind: 'erasure', target: fence.receipt_id, reason: `Import custody was withdrawn by erasure receipt ${fence.receipt_id}` })
    result.push({
      id:item.jobId, source:item.namespace, planId:item.planId, fingerprint:item.fingerprint, caption:item.caption,
      appliedAt:Date.parse(item.approvedAt), state:item.state, effects:totals.get(item.jobId)??0, counts:{}, blockers,
    })
  }
  return result.sort((a,b)=>b.appliedAt-a.appliedAt)
}
