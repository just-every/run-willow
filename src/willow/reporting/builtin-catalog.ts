// Built-ins are read-only definitions. Selecting one never supplies its fields.
export interface BuiltinReport {
 id: string
 name: string
 description: string
 kind: 'workforce' | 'i9-documents' | 'document-receipts' | 'diversity' | 'aca'
 columns: readonly string[]
 measures: readonly string[]
 status: 'active' | 'all'
 calculation: string
}
export const ACA_REPORT_ID = 'builtin-aca-workforce'
const workforce = (id: string, name: string, description: string, columns: string[], measures: string[], calculation: string, status: 'active' | 'all' = 'active'): BuiltinReport => ({ id: `builtin-${id}`, name, description, kind: 'workforce', columns, measures, status, calculation })
export const BUILTIN_REPORTS: readonly BuiltinReport[] = [
 workforce('headcount', 'Headcount', 'People employed on the selected date, within your current report reach.', ['name', 'department', 'location'], ['headcount'], 'One for each person whose selected employment period is in force on the as-of date.'),
 workforce('fte', 'Full-time equivalent', 'Recorded FTE for active people; unreadable or unrecorded values stay unknown.', ['name', 'jobTitle', 'department', 'fte'], ['fte', 'unknownFte'], 'Sum of recorded FTE, rounded to three decimals per person. Unknown and withheld FTE are counted separately.'),
 {
  id: ACA_REPORT_ID,
  name: 'Monthly ACA workforce counts',
  description: 'Record employee hours of service and review monthly full-time and full-time-equivalent counts.',
  kind: 'aca',
  columns: ['name', 'hoursOfService', 'classification', 'fteHours', 'sourceReference', 'recordedAt'],
  measures: ['fullTime', 'fullTimeEquivalents', 'workforce', 'missingHours'],
  status: 'all',
  calculation: 'The roster includes each employee whose recorded employment overlaps the month. Employees with at least 130 hours of service count as full-time. For everyone else, cap each employee’s hours at 120, add those hours, then divide by 120 and round to two decimals. Missing hours or erased employment make the monthly totals unknown.',
 },
 workforce('turnover', 'Turnover', 'Dated leavers and endpoint headcount in your current scope.', ['name', 'department', 'location'], ['turnover'], 'Leavers in the inclusive range divided by the average headcount at its endpoints. Totals and dated sources are withheld when required employment dates are unreadable.', 'all'),
 workforce('tenure', 'Tenure', 'Elapsed employment days using the employment dates you may read.', ['name', 'department', 'tenureDays'], ['tenureDays', 'averageTenureDays', 'unknownTenure'], 'Calendar days since the selected period began, ending at its end date or the as-of date. Unknown and withheld dates do not enter the average.', 'all'),
 workforce('leave-balances', 'Leave balances', 'Effective-dated ledger balances you may read.', ['name', 'department', 'leaveHours'], ['leaveHours', 'unknownLeaveBalances'], 'Sum of readable leave-account balances in hours, following ledger effective dates.'),
 workforce('leave-liability', 'Leave liability', 'Recorded leave valued using separately readable pay and schedule.', ['name', 'department', 'leaveLiability'], ['liability', 'unknownLiability'], 'Hourly rate × balance hours, or salary × balance minutes / (scheduled weekly minutes × 52), rounded half up to cents per person and grouped by currency. Payroll calculation remains with the payroll provider.'),
 workforce('payroll', 'Payroll roster', 'A roster of recorded pay in force, with restricted fields withheld.', ['name', 'employeeNumber', 'jobTitle', 'department', 'employmentType', 'payAmount'], [], 'Pay is the recorded rate and basis in force on the as-of date. This roster does not calculate tax, payments or provider processing.'),
 workforce('open-exceptions', 'Open exceptions', 'Permission-checked pending decisions and approved handoffs.', ['name', 'department', 'openExceptions'], ['openExceptions'], 'Counts reconstructable leave/profile decisions and handoffs plus separately authorized payroll exceptions, with links to those native records.', 'all'),
 workforce('overdue-work', 'Overdue work', 'Person-associated native work overdue on the selected date.', ['name', 'department', 'overdueWork'], ['overdueWork'], 'Current work uses the reader’s current work access. Historical work includes reconstructable lifecycle, leave, profile and payroll records and marks other historical sources unknown. Unassigned employer work is excluded.', 'all'),
 { id: 'builtin-diversity', name: 'Diversity aggregate', description: 'Protected, unfiltered employer-wide voluntary self-identification aggregates. Running this report requires independent employer-wide reporting and aggregate EEO rights.', kind: 'diversity', columns: ['dimension', 'category', 'count'], measures: ['total', 'suppressed'], status: 'active', calculation: 'Uses the native diversity report across the complete active employer population, without person or organization filters. Native complementary suppression protects both dimensions and the total together. Selecting this definition supplies neither reporting nor EEO data authority.' },
 { id: 'builtin-i9-documents', name: 'I-9 document custody', description: 'Published documents in categories explicitly mapped by the owner to the I-9 retention class.', kind: 'i9-documents', columns: ['name', 'category', 'document', 'filename', 'publishedAt'], measures: ['readableDocuments', 'withheldPeople'], status: 'all', calculation: 'Lists the latest published version of each readable document in an explicitly I-9-classified category. Recorded custody is not evidence of examination, attestation, E-Verify processing or statutory completion.' },
 { id: 'builtin-document-receipts', name: 'Document receipt acknowledgements', description: 'Recorded receipt status for readable documents that request acknowledgement.', kind: 'document-receipts', columns: ['name', 'category', 'document', 'filename', 'receipt', 'acknowledgedAt'], measures: ['acknowledged', 'awaitingAcknowledgement', 'withheldPeople'], status: 'all', calculation: 'Uses the latest published native document version and its recorded receipt acknowledgement. Acknowledgement is a receipt, not an electronic signature or verification of a legal form.' },
]
export const builtinReport = (id: string) => BUILTIN_REPORTS.find(report => report.id === id)
