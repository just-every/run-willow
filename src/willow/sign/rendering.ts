import { PDFDocument, StandardFonts } from 'pdf-lib'
import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { insist, now, type Row } from '../core'
import { personView } from '../profile'
import { store } from '../files'
import type { Input } from '../input'
import { bytes, draw } from './custody'

export async function renderFields(env: Bindings, source: { sha256: string; size: number }, fields: Row[], values: Record<string, string>, filename: string) {
 const pdf = await PDFDocument.load(await bytes(env, source.sha256, source.size)).catch(() => null)
 insist(pdf && pdf.getPageCount() > 0, 'signature_pdf_invalid')
 const font = await pdf.embedFont(StandardFonts.Helvetica)
 for (const field of fields) {
  insist(field.page <= pdf.getPageCount(), 'signature_page_missing')
  if (Object.hasOwn(values, field.kind)) draw(pdf.getPage(field.page - 1), font, values[field.kind], field)
 }
 return store(env, { filename, bytes: await pdf.save() })
}

export async function renderSignature(env: Bindings, source: { sha256: string; size: number }, fields: Row[], signer: number, input: Input) {
 const values: Record<string, string> = {
  signature: input.text('name', { max: 100 }),
  initial: input.text('initial', { optional: true, max: 16 }),
  text: input.text('text', { optional: true, max: 160 }),
  date: new Date(now()).toISOString().slice(0, 10),
 }
 const placements = fields.filter(field => field.signer === signer && Object.hasOwn(values, field.kind))
 insist(placements.every(field => values[field.kind]), 'signature_field_required')
 return { values, stored: await renderFields(env, source, placements, values, 'signing-review.pdf') }
}


export async function mergeValues(env:Bindings,actor:Actor,person:string,fields:Row[]) {
 const view=await personView(env,actor,person) as any
 const values:Record<string,string>={}
 for(const field of fields) {
  if(field.kind==='employee_name')values.employee_name=view.legalName
  if(field.kind==='job_title')values.job_title=view.current?.jobTitle??''
  if(field.kind==='work_email')values.work_email=view.workEmail??''
  if(field.kind==='employee_number')values.employee_number=view.employeeNumber??''
  if(field.kind==='start_date')values.start_date=view.current?.startDate??view.employment?.find((p:any)=>p.id===view.selectedPeriod)?.startDate??''
  if(field.kind==='manager_name')values.manager_name=view.current?.manager?.name??''
  if(field.kind==='department')values.department=view.current?.department?.name??''
  if(field.kind==='location')values.location=view.current?.location?.name??''
  if(field.kind==='compensation') {
   const term=view.employment?.flatMap((p:any)=>p.terms).find((t:any)=>t.id===view.current?.id)
   insist(term?.pay,'signature_compensation_denied',403)
   values.compensation=`${term.pay.currency} ${(term.pay.amountCents/100).toFixed(2)} ${term.pay.basis}`
  }
 }
 return values
}
