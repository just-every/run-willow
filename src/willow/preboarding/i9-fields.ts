import { insist } from '../core'
import { requireDate } from '../dates'
import type { Input } from '../input'

export const I9_EDITION = '01/20/25'
export const I9_ACTIONS = ['i9_section1', 'i9_section2'] as const

export const I9_ATTESTATIONS = {
  1: 'I am aware that federal law provides for imprisonment and/or fines for false statements or use of false documents in connection with the completion of this form. I attest, under penalty of perjury, that this information, including my choice of citizenship or immigration status, is true and correct.',
  2: 'I attest, under penalty of perjury, that (1) I have examined the documentation presented by the above-named employee, (2) the above-listed documentation appears to be genuine and to relate to the employee named, and (3) to the best of my knowledge the employee is authorized to work in the United States.',
}

export const I9_CITIZENSHIP = [
  { value: 'citizen', label: 'A citizen of the United States' },
  { value: 'national', label: 'A noncitizen national of the United States' },
  { value: 'permanent_resident', label: 'A lawful permanent resident' },
  { value: 'work_authorized', label: 'An alien authorized to work' },
]

export const I9_EMPLOYEE_FIELDS = [
  ['lastName', 'Last name'], ['firstName', 'First name'], ['middleInitial', 'Middle initial', 'text', true],
  ['otherLastNames', 'Other last names used', 'text', true],
  ['address', 'Street address'], ['apartment', 'Apartment number', 'text', true],
  ['city', 'City or town'], ['state', 'State'], ['zip', 'ZIP code'],
  ['birthDate', 'Date of birth', 'date'], ['ssn', 'U.S. Social Security number', 'text', true],
  ['email', 'Email address', 'email', true], ['phone', 'Telephone number', 'tel', true],
] as const

export const I9_AUTH_FIELDS = [
  ['uscisNumber', 'USCIS A-number'], ['i94Number', 'Form I-94 admission number'],
  ['passportNumber', 'Foreign passport number'], ['passportCountry', 'Country of issuance'],
  ['authorizedUntil', 'Work authorization expiration date'],
] as const

export const I9_DOCUMENT_SLOTS = [
  ['a1', 'List A document'], ['a2', 'List A additional document (if applicable)'],
  ['a3', 'List A additional document (if applicable)'], ['b', 'List B document'], ['c', 'List C document'],
] as const
export const I9_DOCUMENT_FIELDS = [
  ['Title', 'Document title'], ['Issuer', 'Issuing authority'], ['Number', 'Document number'], ['Expires', 'Expiration date (if any)'],
] as const
export const I9_REP_FIELDS = [
  ['representativeTitle', 'Representative title'], ['employerName', 'Employer or organization name'],
  ['employerAddress', 'Employer or organization street address'], ['employerCity', 'Employer city or town'],
  ['employerState', 'Employer state'], ['employerZip', 'Employer ZIP code'],
] as const

export const I9_EVERIFY_STATUSES = [
  { value: 'submitted', label: 'Submitted externally' },
  { value: 'pending', label: 'Pending external action' },
  { value: 'mismatch', label: 'Mismatch / further action' },
  { value: 'authorized', label: 'Employment authorized (external result)' },
  { value: 'closed', label: 'Closed externally' },
]

export function employeeFields(input: Input, signedOn: string) {
  const fields = Object.fromEntries(I9_EMPLOYEE_FIELDS.map(([name, , , optional]) => [name, input.text(name, { optional })]))
  requireDate(fields.birthDate, 'invalid_birthDate')
  insist(fields.birthDate <= signedOn, 'invalid_birthDate')
  insist(!fields.ssn || /^\d{3}-?\d{2}-?\d{4}$/.test(fields.ssn), 'invalid_ssn')
  insist(!fields.email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email), 'invalid_email')
  const citizenship = input.text('citizenship')
  insist(I9_CITIZENSHIP.some(option => option.value === citizenship), 'invalid_i9_citizenship')
  const { uscisNumber, i94Number, passportNumber, passportCountry, authorizedUntil } = Object.fromEntries(
    I9_AUTH_FIELDS.map(([name]) => [name, input.text(name, { optional: true })]),
  )
  const noExpiration = input.flag('noExpiration')
  insist(!!passportNumber === !!passportCountry, 'i9_passport_country_required')
  if (citizenship === 'work_authorized') {
    insist([uscisNumber, i94Number, passportNumber].filter(Boolean).length === 1, 'i9_authorization_identifier_required')
    insist(!!authorizedUntil !== noExpiration, 'i9_authorization_expiration_required')
    if (authorizedUntil) requireDate(authorizedUntil, 'invalid_authorizedUntil')
  } else {
    insist(!i94Number && !passportNumber && !authorizedUntil && !noExpiration, 'unexpected_i9_authorization')
    insist(!!uscisNumber === (citizenship === 'permanent_resident'), 'invalid_i9_uscis_number')
  }
  return { ...fields, citizenship, uscisNumber, i94Number, passportNumber, passportCountry, authorizedUntil, noExpiration: noExpiration ? 'Yes' : '' }
}

export function representativeFields(input: Input) {
  const fields = Object.fromEntries(I9_REP_FIELDS.map(([name]) => [name, input.text(name)]))
  const documentPath = input.text('documentPath')
  insist(documentPath === 'a' || documentPath === 'bc', 'invalid_i9_document_path')
  const documents: Record<string, string> = {}
  for (const [slot] of I9_DOCUMENT_SLOTS) {
    const entries = Object.fromEntries(I9_DOCUMENT_FIELDS.map(([suffix]) => [suffix, input.text(slot + suffix, { optional: true })]))
    const present = Object.values(entries).some(Boolean)
    const selected = documentPath === 'a' ? slot.startsWith('a') : slot === 'b' || slot === 'c'
    insist(!present || selected, 'unexpected_i9_document')
    if (!present && !['a1', 'b', 'c'].includes(slot)) continue
    if (!selected) continue
    insist(entries.Title && entries.Issuer && entries.Number, 'incomplete_i9_document')
    if (entries.Expires) requireDate(entries.Expires, 'invalid_i9_document_expiration')
    for (const [suffix, value] of Object.entries(entries)) documents[slot + suffix] = value
  }
  return { ...fields, ...documents, documentPath, additionalInformation: input.text('additionalInformation', { optional: true, max: 1000 }),
    alternativeProcedure: input.flag('alternativeProcedure') ? 'Yes' : '' }
}
