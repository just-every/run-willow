import { signatureReportRows } from './signature-files'
import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { auditRead } from '../core'
import { employeeCsv, employeeXlsx } from '../export-formats'
import { savedReport } from './definitions'
import { runSavedReport, type ReportResult } from './execute'
import type { HiringReportResult } from './hiring'
import { excludesText } from '../retention/excluded'
export function reportRows(r:ReportResult):string[][] {
 return [[r.definition.name],['As of',r.asOf],['Scope',r.scope],r.columns.map(c=>c.label),...r.rows.map(row=>r.columns.map(c=>row.withheld.includes(c.key)?'Withheld':row.cells[c.key]??'Unknown / not recorded')),
 ['Headcount',String(r.totals.headcount)],['FTE',String(r.totals.fte)],['Unknown FTE',String(r.totals.unknownFte)],['Leave hours',String(r.totals.leaveHours)],...r.totals.liability.map(l=>['Leave liability',l.currency,(l.cents/100).toFixed(2)]),['Unknown liability',String(r.totals.unknownLiability)],['Open exceptions',String(r.totals.openExceptions)],['Overdue work',String(r.totals.overdueWork)],['Work coverage',r.workCoverage.basis],['Unknown historical work',String(r.workCoverage.unknownHistoricalWork)],['Unassigned current overdue work',String(r.workCoverage.unassignedOverdue??'unknown')],['Turnover leavers',String(r.totals.turnover.leavers)],['Turnover denominator',String(r.totals.turnover.denominator)],...r.totals.turnover.sources.map(s=>['Turnover source',s.personId,s.endDate]),...r.totals.turnover.denominatorSources.flatMap(s=>s.people.map(p=>['Headcount denominator source',s.date,p.personId])),['Latest business event',r.sourceFreshness.recordedThrough===null?'Unknown / not recorded':new Date(r.sourceFreshness.recordedThrough).toISOString()],...signatureReportRows(r),['Calculation',r.notes]]
}
function hiringReportRows(report: HiringReportResult): string[][] {
 const { openings, sourceFreshness } = report
 return [
  [report.definition.name], ['As of', report.asOf], ['Scope', report.scope],
  ['Total applications', String(report.totalApplications)], ['Unknown stage', String(report.unknownApplications)],
  ...(report.excludesErased ? [[excludesText(report.excludesErased)]] : []),
  ['Latest recorded stage', sourceFreshness.recordedThrough === null ? 'Unknown / not recorded' : new Date(sourceFreshness.recordedThrough).toISOString()],
  ['Calculation', report.notes],
  ['Opening ID', 'Opening', 'Total applications'],
  ...openings.map(opening => [opening.id, opening.name, String(opening.totalApplications)]),
  ['Opening ID', 'Opening', 'Stage', 'Applications'],
  ...openings.flatMap(opening => opening.stages.map(stage => [opening.id, opening.name, stage.stage ?? 'Unknown / not recorded', String(stage.count)])),
  ['Opening ID', 'Opening', 'Stage', 'Application ID', 'Applicant', 'Source'],
  ...openings.flatMap(opening => opening.stages.flatMap(stage => stage.applications.map(application => [
   opening.id, opening.name, stage.stage ?? 'Unknown / not recorded', application.id, application.name, application.source,
  ]))),
 ]
}
export async function customReportFile(env:Bindings,actor:Actor,id:string,format:'csv'|'xlsx') {
 const saved=await savedReport(env,actor,id),report=await runSavedReport(env,actor,saved.definition,saved.id)
 const rows='kind' in report?hiringReportRows(report):reportRows(report)
 await auditRead(env,actor.id,'report.download',id,{format,asOf:report.asOf})
 const body=format==='csv'?employeeCsv(rows):employeeXlsx(rows)
 const filename='kind' in report?'hiring-pipeline':'workforce-report'
 return new Response(body as BodyInit,{headers:{'content-type':format==='csv'?'text/csv; charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-disposition':`attachment; filename="${filename}.${format}"`,'cache-control':'private, no-store','x-content-type-options':'nosniff'}})
}
