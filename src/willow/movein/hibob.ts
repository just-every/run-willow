import { Buffer } from 'node:buffer'
import { normalizeEmail } from '../../modules/operator-auth/index.mjs'
import type { Bindings } from '../../auth.server'
import { canonicalJson, sha256, type ImportMapping, type Json, type MappingResult, type SourceRecord, type TargetEffect } from '../../modules/import-kit/src/d1/index'
import { DoorError } from '../../modules/import-kit/src/door/protocol'
import { all, insist, one, WillowError } from '../core'
import { customImportSource } from '../custom-fields/import'
import type { Input } from '../input'
import { validateImportedOrganization } from '../organization-import'
import { kitFile, parseDate, type DateOrder, type Preview } from './bamboohr'
import { HIBOB_COLUMNS, hibobColumnKey, hibobPersonId } from './hibob-columns'
import { readCsv } from './tables'

const namespace = 'hibob'
export const HIBOB_MAPPING_VERSION = 'hibob-people-1'
const requiredFields = ['id', 'first', 'last', 'start', 'title'] as const
const requiredLabels = ['Employee ID', 'First name', 'Surname', 'Start date', 'Job title']
const formerStatuses = new Set(['inactive', 'terminated', 'former', 'ended', 'offboarded'])
type Field = keyof typeof HIBOB_COLUMNS
const fields = Object.keys(HIBOB_COLUMNS) as Field[]

function columnIndex(headers: string[]) {
  const normalized = headers.map(hibobColumnKey)
  return Object.fromEntries(fields.map(field => [field,
    HIBOB_COLUMNS[field].map(alias => normalized.indexOf(alias)).filter(index => index >= 0),
  ])) as Record<Field, number[]>
}

function employmentType(value: string) {
  switch (hibobColumnKey(value)) {
    case 'fulltime': return 'full_time'
    case 'parttime': return 'part_time'
    case 'casual': return 'casual'
    case 'fixedterm':
    case 'temporary': return 'fixed_term'
    default: return 'unknown'
  }
}

function addUnique<T>(byName: Map<string, T | null>, name: string, value: T) {
  if (name) byName.set(name, byName.has(name) && byName.get(name) !== value ? null : value)
}

export async function prepareHibob(env: Bindings, input: Input) {
  const company = await one<{ timezone: string; currency: string }>(env, 'SELECT timezone, currency FROM wl_employer')
  insist(company, 'employer_not_configured', 409)
  const order = (input.text('dateFormat', { optional: true, max: 3 }) || 'YMD') as DateOrder
  insist(['DMY', 'MDY', 'YMD'].includes(order), 'invalid_date_format')
  const scheduleId = input.text('schedule', { optional: true, max: 100 }) || null
  if (scheduleId) insist(await one(env, 'SELECT 1 FROM wl_schedules WHERE id=?', scheduleId), 'schedule_not_found', 404)
  for (const name of ['balances', 'documents', 'tables']) insist(!await kitFile(input, name, true), 'hibob_employee_report_only')
  const file = (await kitFile(input, 'employees', false))!
  insist(/\.csv$/i.test(file.filename), 'hibob_csv_required')
  const csv = readCsv(file.bytes, file.filename, { keepBlankRows: true })
  // Bob's export can include a report name and execution date above the headers.
  const headerRow = csv.rows.slice(0, 8).findIndex(row => {
    const indexes = columnIndex(row)
    return requiredFields.every(field => indexes[field].length)
  })
  insist(headerRow >= 0, 'hibob_headers', 400, { needs: requiredLabels })
  const headers = csv.rows[headerRow].map(header => header.trim())
  const dataRows = csv.rows.slice(headerRow + 1)
  insist(dataRows.some(cells => cells.some(cell => cell.trim())), 'hibob_no_workers')
  const labeled = headers.filter(Boolean).map(header => header.toLowerCase())
  const normalized = headers.map(hibobColumnKey)
  const mappedLabels = new Set<string>(Object.values(HIBOB_COLUMNS).flat())
  const mappedHeadings = normalized.filter(header => mappedLabels.has(header))
  insist(new Set(labeled).size === labeled.length && new Set(mappedHeadings).size === mappedHeadings.length, 'hibob_duplicate_headers')
  const columns = columnIndex(headers)
  const hash = sha256(file.bytes)
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: company.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now())
  const custom = await customImportSource(env, input, today)
  const knownColumns = new Set(Object.values(columns).flat().map(index => headers[index].toLowerCase()))
  const customColumns = new Set<string>()
  const customMapping = custom.definitions.map(definition => {
    const header = input.text(`customColumn_${definition.key}`, { optional: true, max: 200 }) || `custom:${definition.key}`
    customColumns.add(header.toLowerCase())
    return [definition.definitionVersionId, header.toLowerCase()]
  })
  const customMappingHash = customMapping.length ? sha256(canonicalJson([custom.carry.customEffectiveFrom, customMapping])) : null
  const unmapped = headers.filter(header => header && !knownColumns.has(header.toLowerCase()) && !customColumns.has(header.toLowerCase()))
  const existingPeople = await all<{ id: string; work_email: string | null; employee_number: string | null }>(env, 'SELECT id,work_email,employee_number FROM wl_people')
  const existingEmails = new Map(existingPeople.filter(person => person.work_email).map(person => [person.work_email!.toLowerCase(), person.id]))
  const existingNumbers = new Map(existingPeople.filter(person => person.employee_number).map(person => [person.employee_number!, person.id]))
  const preview: Preview = {
    fingerprint: '', counts: {}, people: { active: 0, upcoming: 0, former: 0 },
    create: { departments: [], locations: [] }, rejected: [], attention: [], unknowns: [],
    balances: [], documents: [], tables: [],
    gaps: [
      'Each worker contributes one employment period with the role, site and reporting line in this snapshot. Earlier employment and job changes require separate records.',
      'Pay, payroll identifiers, leave balances, documents and record tables require separate setup in Willow.',
      'Willow derives employment status from Start date and Termination date. HiBob lifecycle statuses, including leave, do not create Willow leave or lifecycle records.',
      ...(unmapped.length ? [`Columns without a Willow mapping: ${unmapped.join(', ')}.`] : []),
    ],
    carry: {},
  }
  const mapped = new Map<string, MappingResult>()
  const records: SourceRecord[] = []
  function record(kind: string, sourceId: string, payload: Json, row: number, result: MappingResult) {
    const payloadHash = sha256(canonicalJson(payload))
    records.push({ namespace, kind, sourceId, payload, payloadHash, artifactHash: hash, location: { artifact: file.filename, row } })
    mapped.set(canonicalJson([kind, sourceId, payloadHash]), result)
  }

  const seen = new Map<string, number>(), emails = new Set<string>(), numbers = new Set<string>()
  const rows = dataRows.flatMap((cells, index) => {
    if (!cells.some(cell => cell.trim())) return []
    const row = headerRow + index + 2
    const supplied = (field: Field) => columns[field].filter(index => cells[index]?.trim())
    const at = (field: Field) => cells[supplied(field)[0]]?.trim() ?? ''
    const payload = {
      provider: namespace, row,
      cells: Object.fromEntries(headers.flatMap((header, index) => header ? [[header, cells[index] ?? '']] : [])),
      overflow: cells.filter((cell, index) => !headers[index] && cell.trim()),
    }
    const id = at('id'), earlier = seen.get(id), personId = hibobPersonId(id)
    const sourceId = canonicalJson(id && !earlier ? ['id', id] : ['row', row])
    const email = at('email').toLowerCase(), number = at('number')
    const start = parseDate(at('start'), order), end = parseDate(at('end'), order)
    const location = `${file.filename} row ${row}`
    if (id && !earlier) seen.set(id, row)
    const reject = (reason: string) => {
      preview.rejected.push({ location, reason })
      record('person', sourceId, { ...payload, rejection: reason }, row, { effects: [], rejection: reason })
      return []
    }
    if (cells.slice(headers.length).some(cell => cell.trim())) return reject('more values than report columns')
    const unlabeled = headers.flatMap((header, index) => !header && cells[index]?.trim() ? [index + 1] : [])
    if (unlabeled.length) return reject(`values in unnamed columns: ${unlabeled.join(', ')}`)
    if (!id) return reject('missing Employee ID')
    if (earlier) return reject(`duplicate Employee ID from row ${earlier}`)
    if (!at('first') || !at('last') || !at('title')) return reject('missing First name, Surname or Job title')
    if (!start) return reject('missing or unreadable Start date')
    if (at('end') && !end) return reject('unreadable Termination date')
    if (end && end < start) return reject('Termination date precedes Start date')
    if (!end && supplied('status').some(index => formerStatuses.has(hibobColumnKey(cells[index])))) return reject('former worker without a Termination date')
    if (email) {
      try { normalizeEmail(email) } catch { return reject('unreadable work email') }
    }
    if (email && emails.has(email)) return reject('work email already used by another row in this report')
    if (number && numbers.has(number)) return reject('Employee Number already used by another row in this report')
    if ((existingEmails.has(email) && existingEmails.get(email) !== personId) ||
        (existingNumbers.has(number) && existingNumbers.get(number) !== personId)) {
      return reject('work email or Employee Number already belongs to another Willow person')
    }
    let values: Record<string, string>
    try { values = custom.forPerson(personId, payload.cells, sha256(canonicalJson(payload))) }
    catch (error) { if (error instanceof WillowError) return reject(`custom field: ${error.code}`); throw error }
    if (email) emails.add(email)
    if (number) numbers.add(number)
    const legalName = `${at('first')} ${at('last')}`
    const preferredName = at('preferred'), birth = parseDate(at('birth'), order)
    for (const field of fields) {
      const ignored = supplied(field).slice(1).filter(index =>
        cells[index].trim() !== at(field) && !customColumns.has(headers[index].toLowerCase()))
      if (ignored.length) preview.attention.push({ location, reason: `Conflicting values in ${ignored.map(index => headers[index]).join(', ')}; used ${headers[supplied(field)[0]]}.` })
    }
    if (at('birth') && !birth) preview.attention.push({ location, reason: 'unreadable Date of birth; left empty' })
    const person: TargetEffect = { targetKind: 'person', targetId: personId, value: {
      ...values, legalName, preferredName: preferredName || null, workEmail: email || null, employeeNumber: number || null,
      private: { personal_email: at('personalEmail').toLowerCase() || null, phone: at('phone') || null, address: null, date_of_birth: birth, emergency_contact: null },
    } }
    return [{ row, sourceId, id, person, at, supplied, location, payload, legalName, preferredName, start, end }]
  })

  const byId = new Map(rows.map(row => [row.id, row]))
  const byName = new Map<string, typeof rows[number] | null>()
  for (const row of rows) {
    addUnique(byName, row.legalName.toLowerCase(), row)
    if (row.preferredName) addUnique(byName, `${row.preferredName} ${row.at('last')}`.toLowerCase(), row)
  }
  const periodMappings: { effects: TargetEffect[] }[] = []
  const dimension = async (kind: 'department' | 'location', table: 'wl_departments' | 'wl_locations', field: 'department' | 'site') => {
    const existing = await all<{ id: string; name: string }>(env, `SELECT id,name FROM ${table} ORDER BY id`)
    const byName = new Map(existing.map(item => [item.name.toLowerCase(), item]))
    const ids = new Map<string, string>()
    for (const row of rows) {
      const name = row.at(field), key = name.toLowerCase()
      if (!key || ids.has(key)) continue
      const id = sha256(`willow:${namespace}:${kind}:${key}`)
      const prior = byName.get(key)
      ids.set(key, prior?.id ?? id)
      if (prior && prior.id !== id) {
        record(kind, key, { name }, 0, { effects: [], unmapped: [{ reason: `uses the existing Willow ${kind}` }] })
        continue
      }
      if (!prior) preview.create[kind === 'department' ? 'departments' : 'locations'].push(name)
      record(kind, key, { name }, 0, { effects: [{ targetKind: kind, targetId: id, value: kind === 'location' ? { name, timezone: company.timezone } : { name } }] })
    }
    return ids
  }
  const departments = await dimension('department', 'wl_departments', 'department')
  const locations = await dimension('location', 'wl_locations', 'site')
  for (const row of rows) record('person', row.sourceId,
    customMappingHash ? { ...row.payload, customMappingHash } : row.payload, row.row, { effects: [row.person] })
  for (const row of rows) {
    const { at, start, end } = row
    const managerId = at('managerId'), managerName = at('managerName')
    const manager = managerId ? byId.get(managerId) : byName.get(managerName.toLowerCase())
    const managerPersonId = manager && manager !== row ? manager.person.targetId : null
    if ((managerId || managerName) && !managerPersonId) {
      preview.attention.push({ location: row.location, reason: manager === row ? 'manager is the same worker; left empty' : 'manager is absent, rejected or ambiguous in this report; left empty' })
    }
    if (managerId && managerName && managerPersonId && byName.get(managerName.toLowerCase()) !== manager &&
        !row.supplied('managerName').some(index => customColumns.has(headers[index].toLowerCase()))) {
      preview.attention.push({ location: row.location, reason: 'Reports to did not match the worker identified by Manager’s ID; used the ID.' })
    }
    const departmentId = departments.get(at('department').toLowerCase()) ?? null
    const locationId = locations.get(at('site').toLowerCase()) ?? null
    const typeField = (['type', 'contract'] as const).find(field => employmentType(at(field)) !== 'unknown')
    const type = typeField ? employmentType(at(typeField)) : 'unknown'
    for (const field of ['type', 'contract'] as const) {
      const column = row.supplied(field)[0]
      if (column !== undefined && !customColumns.has(headers[column].toLowerCase()) &&
          (type === 'unknown' || employmentType(at(field)) !== type)) {
        preview.attention.push({ location: row.location, reason: `${headers[column]} could not be carried across as Willow’s employment type.` })
      }
    }
    const missing = [
      [at('email'), 'work email'], [departmentId, 'department'], [locationId, 'site'],
      [managerPersonId, 'manager'], [scheduleId, 'working schedule'], [type !== 'unknown', 'employment type'],
    ].filter(([value]) => !value).map(([, label]) => String(label))
    if (missing.length) preview.unknowns.push({ person: row.legalName, missing })
    preview.people[end && end < today ? 'former' : start > today ? 'upcoming' : 'active']++
    const periodId = sha256(`willow:${namespace}:period:${row.id}`)
    const result = { effects: [{ targetKind: 'period', targetId: periodId, value: {
      person: row.person.targetId, startDate: start, endDate: end, endReason: end ? 'Ended before the move to Willow (from HiBob)' : null,
      employmentType: type, payrollId: null,
      terms: { id: sha256(`${periodId}:terms`), jobTitle: at('title'), departmentId, locationId, managerPersonId, scheduleId, reason: 'Imported from HiBob', status: 'active' },
      pay: { basis: 'unknown', amountCents: null, currency: company.currency },
    } }] }
    periodMappings.push(result)
    record('employment', row.sourceId, {
      ...row.payload,
      // Catch-up compares source payloads before calling the mapping. Include
      // resolved links and date/schedule choices, which can change independently
      // of the text in this employee's row.
      employmentMappingHash: sha256(canonicalJson(result.effects[0].value)),
    }, row.row, result)
  }
  await validateImportedOrganization(env, periodMappings)

  preview.carry = {
    dateFormat: order, ...(scheduleId ? { schedule: scheduleId } : {}),
    employees_name: file.filename, employees_b64: Buffer.from(file.bytes).toString('base64'),
    ...(custom.definitions.length ? custom.carry : {}),
  }
  const mapping: ImportMapping = {
    version: HIBOB_MAPPING_VERSION,
    map(source) {
      // Base screens source payloads before mapping. Never recover a scrubbed value from this cache.
      const result = mapped.get(canonicalJson([source.kind, source.sourceId, source.payloadHash]))
      if (!result) throw new DoorError('source_credential', 422, { reason: 'HiBob source values changed during credential screening. Remove credential columns and upload again.' })
      return result
    },
  }
  return { records, preview, mapping, files: new Map<string, Uint8Array>(), hashes: new Map<string, string>() }
}
