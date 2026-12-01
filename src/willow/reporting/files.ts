import { signatureReportRows } from './signature-files'
import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { auditRead } from '../core'
import { employeeCsv, employeeXlsx } from '../export-formats'
import { excludesText } from '../retention/excluded'
import { savedReport } from './definitions'
import { runReport, type ReportResult } from './execute'
import { searchReportRows } from './search'

function tableRows(report: ReportResult, rows: ReportResult['rows']): string[][] {
 return [
  report.columns.map(column => column.label),
  ...rows.map(row => report.columns.map(({ key }) => row.withheld.includes(key) ? 'Withheld' : row.cells[key] ?? 'Unknown / not recorded')),
 ]
}

function reportHeading(report: ReportResult): string[][] {
 const heading = [[report.definition.name], ['As of', report.asOf], ['Scope', report.scope]]
 if (report.excludesErased) heading.push([excludesText(report.excludesErased)])
 return heading
}

export function reportRows(r:ReportResult):string[][] {
 return [...reportHeading(r),...tableRows(r,r.rows),
 ['Headcount',String(r.totals.headcount)],['FTE',String(r.totals.fte)],['Unknown FTE',String(r.totals.unknownFte)],['Leave hours',String(r.totals.leaveHours)],...r.totals.liability.map(l=>['Leave liability',l.currency,(l.cents/100).toFixed(2)]),['Unknown liability',String(r.totals.unknownLiability)],['Open exceptions',String(r.totals.openExceptions)],['Overdue work',String(r.totals.overdueWork)],['Work coverage',r.workCoverage.basis],['Unknown historical work',String(r.workCoverage.unknownHistoricalWork)],['Unassigned current overdue work',String(r.workCoverage.unassignedOverdue??'unknown')],['Turnover leavers',String(r.totals.turnover.leavers)],['Turnover denominator',String(r.totals.turnover.denominator)],...r.totals.turnover.sources.map(s=>['Turnover source',s.personId,s.endDate]),...r.totals.turnover.denominatorSources.flatMap(s=>s.people.map(p=>['Headcount denominator source',s.date,p.personId])),['Latest business event',r.sourceFreshness.recordedThrough===null?'Unknown / not recorded':new Date(r.sourceFreshness.recordedThrough).toISOString()],...signatureReportRows(r),['Calculation',r.notes]]
}
export async function customReportFile(env:Bindings,actor:Actor,id:string,format:'csv'|'xlsx',params:URLSearchParams) {
 const saved=await savedReport(env,actor,id),report=await runReport(env,actor,saved.definition,saved.id)
 const search = searchReportRows(report, params)
 const rows = search.query ? [...reportHeading(report),
  ['View', 'Matching rows only'], ...tableRows(report, search.rows)] : reportRows(report)
 await auditRead(env,actor.id,'report.download',id,{format,asOf:report.asOf,...(search.query ? { matchingRows: search.rows.length } : {})})
 const body=format==='csv'?employeeCsv(rows):employeeXlsx(rows)
 return new Response(body as BodyInit,{headers:{'content-type':format==='csv'?'text/csv; charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-disposition':`attachment; filename="workforce-report.${format}"`,'cache-control':'private, no-store','x-content-type-options':'nosniff'}})
}
