import type { Bindings } from '../../auth.server'
import { can, canAbout, type Actor } from '../actor'
import { all, auditRead, insist } from '../core'
import { effectiveField, fieldSchemas, type EffectiveField, type FieldSchema } from './store'
import type { FieldClassification, FieldDefinition, FieldValue, FieldValueRevision, FieldValueRow } from './types'
import { isISODate } from './validate'
import type { DirectoryPerson } from '../organization'

export type ReadableDefinition = { classification: FieldClassification; employeeRead: boolean; managerRead: boolean }

/** Existing current-or-first-upcoming reports and current flags confer general-field access. */
export function readsCustomField(actor: Actor, personId: string, definition: ReadableDefinition): boolean {
  if (actor.owner) return true
  if (definition.classification === 'hr') return canAbout(actor, 'people.private', personId)
  if (definition.classification === 'payroll') return canAbout(actor, 'pay.read', personId)
  return canAbout(actor, 'people.manage', personId) || (actor.personId === personId && definition.employeeRead) ||
    (actor.reports.has(personId) && definition.managerRead)
}

export function valueFromRow(row: FieldValueRow): FieldValueRevision {
  return { id: row.id, personId: row.person_id, fieldId: row.field_id, definitionVersionId: row.definition_version_id,
    effectiveFrom: row.effective_from, sequence: row.sequence, value: JSON.parse(row.value_json), correctsId: row.corrects_id,
    origin: row.origin, revision: row.revision, recordedAt: row.recorded_at, recordedBy: row.recorded_by }
}

function fieldReadPolicy(schema: FieldSchema, selected: EffectiveField, today: string) {
  const current = schema.versions.find(version => version.effectiveFrom <= today)
  // No future visibility flag grants early access to a newly scheduled field.
  return current ? effectiveField(schema, current)! : { ...selected, employeeRead: false, managerRead: false }
}

/** Shared person projection for HTML, agents, previews, reports and exports. */
export async function personCustomFields(env: Bindings, actor: Actor, personId: string, asOf = actor.today,
  allow?: (definition: EffectiveField) => boolean) {
  insist(isISODate(asOf), 'invalid_asOf')
  const schemas = await fieldSchemas(env, asOf)
  const readable = schemas.flatMap(schema => {
    const selected = effectiveField(schema)
    const policy = selected && fieldReadPolicy(schema, selected, actor.today)
    return selected && policy && readsCustomField(actor, personId, policy) && (!allow || allow(policy)) ? [{ schema, selected, policy }] : []
  })
  // Filter identities before constructing any SQL that selects value_json. Bound chunks stay within D1's parameter limit.
  const chunks = Array.from({ length: Math.ceil(readable.length / 50) }, (_, index) => readable.slice(index * 50, (index + 1) * 50))
  const rows = (await Promise.all(chunks.map(chunk => all<FieldValueRow>(env,
    `SELECT * FROM wl_custom_field_values WHERE person_id = ? AND field_id IN (${chunk.map(() => '?').join(',')}) ORDER BY effective_from DESC, sequence DESC`,
    personId, ...chunk.map(field => field.schema.id))))).flat()
  if (readable.some(field => field.schema.classification !== 'general')) {
    await auditRead(env, actor.id, 'customField.private.read', personId, { asOf, fields: readable.filter(field => field.schema.classification !== 'general').map(field => field.schema.id) })
  }
  return { asOf, fields: readable.map(({ schema, selected, policy }) => {
    const history = rows.filter(row => row.field_id === schema.id).map(valueFromRow)
    const revision = history.find(row => row.effectiveFrom <= asOf)
    return { id: schema.id, key: schema.key, classification: schema.classification, definition: selected,
      currentDefinition: policy, value: revision?.value ?? null, valueRevisionId: revision?.id ?? null,
      definitions: schema.versions, history }
  }) }
}

export type PersonCustomFields = Awaited<ReturnType<typeof personCustomFields>>

type DirectoryCustomPerson = DirectoryPerson & { customFields?: Record<string, FieldValue> }

export function displayCustomValue(value: FieldValue, definition: FieldDefinition | undefined): string {
  if (value === null) return 'Not recorded'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (definition?.type === 'select') return definition.validation.options.find(option => option.value === value)?.label ?? value
  return value
}

const searchText = (text: string) => text.normalize('NFKC').toLocaleLowerCase('en-US')

/**
 * The caller supplies already admitted directory rows. Only the explicitly
 * selected general field is projected, and only for people the actor can read
 * it about today. Search matches an exact option key or a case-insensitive
 * substring of the displayed value.
 */
export async function directoryCustomField(env: Bindings, actor: Actor, people: DirectoryPerson[], asOf: string,
  params: URLSearchParams, showChoices = false) {
  const key = (params.get('directoryField') ?? '').trim()
  const query = searchText((params.get('directoryValue') ?? '').trim())
  insist(!key || /^[a-z][a-z0-9_]{0,63}$/.test(key), 'invalid_field_key')
  insist(query.length <= 200 && (!query || key), 'invalid_directory_field_search')
  const choices: { value: string; label: string }[] = []
  const unmodifiedRows: DirectoryCustomPerson[] = people
  if (!key && !showChoices) return { choices, selection: null, rows: unmodifiedRows }

  const fields = (await fieldSchemas(env, asOf)).flatMap(schema => {
    const selected = effectiveField(schema)
    if (!selected || selected.classification !== 'general' || selected.retired) return []
    if (!showChoices && selected.key !== key) return []
    const policy = fieldReadPolicy(schema, selected, actor.today)
    if (policy.retired) return []
    const readable = (person: DirectoryPerson) => readsCustomField(actor, person.id, policy)
    if (!can(actor, 'people.manage') && !people.some(readable)) return []
    choices.push({ value: selected.key, label: selected.label })
    return [{ selected, readable }]
  })
  const field = fields.find(field => field.selected.key === key)
  if (!field) return { choices, selection: null, rows: query ? [] : unmodifiedRows }

  const { selected: definition } = field
  const readableIds = people.filter(field.readable).map(person => person.id)
  const values = readableIds.length ? await all<{ person_id: string; value_json: string }>(env, `
    SELECT person_id, value_json FROM (
      SELECT person_id, value_json, ROW_NUMBER() OVER (PARTITION BY person_id ORDER BY effective_from DESC, sequence DESC) AS rank
      FROM wl_custom_field_values WHERE field_id = ? AND effective_from <= ?
      AND person_id IN (SELECT value FROM json_each(?))
    ) WHERE rank = 1`, definition.id, asOf, JSON.stringify(readableIds)) : []
  const byPerson = new Map<string, FieldValue>(readableIds.map(id => [id, null]))
  for (const row of values) byPerson.set(row.person_id, JSON.parse(row.value_json) as FieldValue)
  const label = (value: FieldValue) => value === null ? '—' : displayCustomValue(value, definition)
  const rows: DirectoryCustomPerson[] = people.flatMap(person => {
    const value = byPerson.get(person.id)
    if (query && (value == null || (!searchText(label(value)).includes(query)
      && !(definition.type === 'select' && typeof value === 'string' && searchText(value) === query)))) return []
    return [value === undefined ? person : { ...person, customFields: { [key]: value } }]
  })
  return { choices, selection: { key, label: definition.label, display: label }, rows }
}
