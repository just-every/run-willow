import { PDFDocument, StandardFonts, type PDFPage } from 'pdf-lib'
import type { Input } from '../input'
import { insist } from '../core'
// The bundled IRS form is the 2026 revision (created Dec 8, 2025).
// XFA and document/field scripts are removed. The original is at irs.gov/pub/irs-pdf/fw4.pdf.
import blankForm from './form-2026.pdf?inline'

export const W4_YEAR = 2026
export const W4_ACTION = 'federal_w4'
export const W4_DECLARATION = 'Under penalties of perjury, I declare that this certificate, to the best of my knowledge and belief, is true, correct, and complete.'

export const FILING_STATUSES = [
  { value: 'single', label: 'Single or Married filing separately' },
  { value: 'joint', label: 'Married filing jointly or Qualifying surviving spouse' },
  { value: 'head', label: 'Head of household' },
]

const AMOUNTS = [
  ['childCredits', 'f1_06', 'Step3_ReadOrder[0].'],
  ['otherDependentCredits', 'f1_07', 'Step3_ReadOrder[0].'],
  ['totalCredits', 'f1_08', ''],
  ['otherIncome', 'f1_09', ''],
  ['deductions', 'f1_10', ''],
  ['extraWithholding', 'f1_11', ''],
] as const

export async function signedW4(input: Input, signedOn: string) {
  insist(input.text('formYear', { max: 4 }) === String(W4_YEAR), 'w4_form_changed', 409)
  insist(input.flag('declare'), 'w4_declaration_required')
  const doc = await PDFDocument.load(blankForm)
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const text = (name: string, max: number) => {
    const value = input.text(name, { max })
    insist(!/[\p{Cc}\p{Cf}]/u.test(value), 'w4_printable_text')
    try { font.encodeText(value) } catch { insist(false, 'w4_printable_text') }
    return value
  }
  const first = text('firstName', 80), last = text('lastName', 80)
  const signature = text('signature', 161)
  insist(signature.normalize('NFC') === `${first} ${last}`.normalize('NFC'), 'w4_signature_mismatch')
  const ssn = input.text('ssn', { max: 11 })
  insist(/^(?:\d{9}|\d{3}-\d{2}-\d{4})$/.test(ssn), 'invalid_w4_ssn')
  const digits = ssn.replaceAll('-', '')
  const status = FILING_STATUSES.findIndex(item => item.value === input.text('filingStatus', { max: 6 }))
  insist(status >= 0, 'invalid_w4_filing_status')
  const exempt = input.flag('exempt'), multipleJobs = input.flag('multipleJobs')
  const amounts = AMOUNTS.map(([name, field, parent]) => {
    const value = input.text(name, { max: 12, optional: true })
    insist(!value || /^\d{1,9}(?:\.\d{1,2})?$/.test(value), 'invalid_w4_amount')
    return { field, parent, value }
  })
  insist(!exempt || (!multipleJobs && amounts.every(amount => !amount.value)), 'w4_exempt_conflict')

  const form = doc.getForm()
  const pagePrefix = 'topmostSubform[0].Page1[0].'
  const fill = (name: string, value: string) => form.getTextField(pagePrefix + name + '[0]').setText(value)
  fill('Step1a[0].f1_01', first)
  fill('Step1a[0].f1_02', last)
  fill('Step1a[0].f1_03', text('address', 110))
  fill('Step1a[0].f1_04', text('cityStateZip', 100))
  fill('f1_05', `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`)
  form.getCheckBox(pagePrefix + `c1_1[${status}]`).check()
  if (multipleJobs) form.getCheckBox(pagePrefix + 'c1_2[0]').check()
  if (exempt) form.getCheckBox(pagePrefix + 'c1_3[0]').check()
  for (const amount of amounts) if (amount.value) fill(amount.parent + amount.field, amount.value)
  form.updateFieldAppearances(font)
  form.flatten({ updateFieldAppearances: false })

  const certificate: PDFPage = doc.getPages()[0]
  certificate.drawText(signature, { x: 96, y: 96, font, size: Math.min(10, 350 / font.widthOfTextAtSize(signature, 1)) })
  certificate.drawText(signedOn, { x: 460, y: 96, font, size: 10 })
  return await doc.save()
}
