# Moving in

Willow's signed-in owner opens **Move in** (`/app/import`). The page, `rer` /
Business clients share Base's single import door: upload → plan → reviewed
fingerprint → apply → reconcile → undo. The former `import.preview`,
`import.apply` and `import.job` APIs are removed. People managers retain their
existing legacy import summaries; new import authority belongs to the owner.

Uploads and plans are private custody, not new people or employment records.
The owner reviews counts, rejections, unknowns and gaps before applying the
exact reviewed plan. The page identifies the review by employee filename and
employment/native-write counts; the transport retains the fingerprint binding
in hidden form fields. Document uploads are privately staged under their content
digests before the native records are created. Each import keeps original
bundle bytes, a journal and the source row behind every native record.

The public owner transport is POST `/api/operator/import/{uploads,plan,apply,
status,reconcile,undo}`, with the ordinary signed-in cookie, exact `Origin`,
`Content-Type: application/json` and `X-Import-Source: bamboohr`. Upload a JSON
bundle whose `employees`, optional `jobHistory`, `compensationHistory`,
`balances`, `documents` and `tables` values contain
`{filename,base64}`; `dateFormat`, `schedule` and `map_<normalized-type>` select
the same mappings as the form. The string fields `employees_name` plus
`employees_b64` (and the corresponding optional file pairs) are also accepted
by the same reader. Files remain limited to 8 MB each. Send chunks of at most
65,536 bytes with upload name, total size/count, index, bundle/chunk SHA-256
and base64. Plan with `{uploadId}`; apply with `{planId,reviewedFingerprint}`
until `job.state` is `completed`; reconcile/status/undo take `{planId}`.
Undo repeats until `undone`; interrupted calls keep the same plan and review.
The Base [door protocol](src/modules/import-kit/src/door/README.md) describes
these fields and responses.

Business uses `/api/rer/import/*` with action-bound signed grants from the
configured owner-claim trust ring. It starts disabled unless the trusted provisioning flag `RER_IMPORT_DOOR=on` records prior owner approval. That flag heals an interrupted first claim or later owner sign-in only when no setting exists, never overriding an owner disable or key revocation. The owner controls it
and permanent key revocations through `import.settings` / `import-settings`.
The owner can always reconcile and undo Business jobs even while Business is
off. History labels who approved locally or via Business. Revoked keys never
return when the setting is enabled again. Imported records confer no access
or external activation. The employee report describes employment and supplies
no verified sign-in state. Any separately authorized Willow access is managed
outside the import. Installation restore disables Business imports and
connections, while keeping custody, approvals and permanent revocations.
DATA-002 must cover door uploads, snapshots, lineage and grant metadata when
native retention/erasure is added; this adoption does not claim erasure exists.

## Rippling employee report

Follow the [Rippling download and upload steps](docs/move-in.md#rippling) to
bring across one employment period per worker. For API clients use the same
upload envelope with just `employees` and any date, schedule or custom field
options. Send `X-Import-Source: rippling` for each owner request, or request a
Business grant with namespace `rippling`. Preview, history, repeat import,
reconciliation and undo use the same door.

## BambooHR files

**Employee report** (required, `.csv`, `.xlsx` or saved-report `.json`). For a
workbook Willow reads the first sheet. For JSON use the unmodified response
from [Get Report by ID](https://documentation.bamboohr.com/reference/get-report-by-id)
(`GET /api/v1/custom-reports/{id}`). Request a page size large enough to include
every row, up to the API's 1,000-row limit. Use a CSV or XLSX report for larger
rosters. Willow checks the reported total, pagination and actual row count, and
refuses incomplete or aggregated reports. The total covers the report's
filters, so include former employees. Willow reads JSON field keys
(`eeid`, `email`, `jobInformationJobTitle` and related keys), regardless of
renamed display labels. Use `supervisorEid` for a manager’s internal ID and
`jobInformationReportsTo` for their name. A name must identify one person. Use the exact field key when mapping a typed custom
field. Preview lists nonempty unmapped values by source row and field name.
URLs remain in the retained file unless mapped as a custom value. Import never
downloads linked files.

CSV and workbook columns are
matched by BambooHR's documented field names (documentation.bamboohr.com,
"List of field names", read 2026-10-11) or their report labels (case and
punctuation ignored, so `Employee #` matches `employeeNumber`):

| Field | Used for |
| --- | --- |
| `id` (or `employeeNumber`) | the stable identifier; rows without one are rejected |
| `firstName`, `lastName`, `preferredName` | the person |
| `workEmail` | sign-in access later; must not belong to an existing Willow person |
| `homeEmail`, `mobilePhone`, `address1`, `address2`, `city`, `state`, `zipcode`, `country`, `dateOfBirth` | private details |
| `hireDate` (required), `terminationDate`, `status` | the employment period; `Inactive` without a termination date is rejected |
| `employmentStatus` | Full-Time, Part-Time, Casual, Contract/Fixed term; anything else is imported as unknown |
| `jobTitle` (required when there is no usable job history), `department`, `location`, `supervisorEId` (or `reportsTo`) | job details for employees without job history; missing departments and locations are created |
| `payRate`, `payType`, `paidPer`, optional `currency` | pay when it is a yearly salary or an hourly rate; otherwise pay is imported as unknown |

**Job history** (optional `.csv` or `.json`, `jobHistory`): `employeeId` or
`employeeNumber`, `date` (or `Effective Date`), and `jobTitle`.
Each row is a job snapshot. Optional `department`, `location` and
`supervisorEId` or `reportsTo` columns supply the team's details.
The manager must match an employee in the same report by ID, employee number
or unique name. Unresolved managers are flagged in the preview.
When a history file includes both `id` and `employeeId`, `id` is a source
row ID. Willow keeps it with the original and lists it as unmapped.
When both employee identifiers are available in both files, they must agree.
An employee report with just employee numbers can match a history row by
its unique number even when the history also includes an employee ID.

**Compensation history** (optional `.csv` or `.json`, `compensationHistory`):
`employeeId` or `employeeNumber`, `startDate` (or `Effective Date`), `rate`
(or `Pay Rate`), `type` (or `Pay Type`), optional `paidPer` and `currency`.
Willow accepts yearly salary and hourly rates in a nonnegative decimal
amount with up to two decimal places. Supply a three-letter currency in its
own column or with the rate. Willow recognizes `€` as EUR and `£` as GBP.
For unlabeled amounts and bare `$` rates, Willow uses the company's currency
when compatible. Rows with conflicting currency information are rejected.

For history JSON, save the raw array from
[Get Employee Table Data](https://documentation.bamboohr.com/reference/get-employee-table-data).
Use `/employees/all/tables/jobInfo` for `jobHistory` and
`/employees/all/tables/compensation` for `compensationHistory`. Each row
carries the employee ID and its own source row ID. Compensation accepts a
`rate` such as `{"currency":"CAD","value":"42.05"}`. The receipt identifies
each table row by employee and row ID. Its `carried` flag follows reconciliation
of the employment period that owns the dated values. A rejected row, repeat
or unconfirmed period has a reason. For saved reports, `sourceNotice` records
identify partial mappings by source row, including snapshot fields superseded
by dated tables. They contribute no native writes.

The owner's preview lists mapped employees, dates, proposed pay rates, unmapped columns and rejected
rows. History dates must fall within the employment period in the employee
report. Rows of the same kind with matching mapped values for one person and
date are collapsed. Rows with conflicting mapped values are rejected. Willow combines job and
pay changes effective on the same date and carries each forward until its
next change. If a history CSV has rows for a person, values before the first
valid date for that kind of history are unknown. For employees with no rows
of that kind, the employee report supplies the job or pay snapshot. Pay reads follow
Willow's current compensation permissions, including for past dates.
An untouched history import can be undone. For a catch-up, include all
previously imported job and pay dates for each employment you are updating.
The preview flags employment that a later Willow edit prevents from changing.

**Time-off balances** (optional `.csv`; Willow's shape, since BambooHR has no
single balance export): `id` (or `employeeNumber`), `timeOffType`, `balance`,
`units` (`hours`), `asOf` (the cutover date). The type maps to a Willow leave
policy of the same name (or one you choose in the preview) that has an
approved version. Balances in days are rejected: convert them with the
person's schedule first. Each balance arrives as a **proposed** opening
balance that a leave manager signs off.

**Documents** (optional `.zip`): a `manifest.csv` with `file`, `id`,
`category`, `title`, and the files it names. The category must already exist
in Willow; documents keep its access and never appear in the directory.

**Record tables** (optional, PEOPLE-003): a `.zip` holding `tables/<table>.csv`
files (such as a Willow records bundle exported with its `tables` section), or
one `<table>.csv`. Each file names the person by `employeeNumber` (or a
BambooHR `id` column), may carry `effectiveFrom` and `row_id`, and has one
column per table column key; other columns are ignored. Rows are validated
against the destination's table definitions: emergency contacts, education,
certifications and assets are built in, and a custom table must be defined in
Willow first or its rows are refused by name. A second primary emergency
contact for one person is refused. Imported rows keep their table's access,
repeat without duplicates and undo strictly; a later change in Willow blocks
undo.

Dates are read as `YYYY-MM-DD` (BambooHR's API form) unless you choose
day/month/year or month/day/year in the preview. Files up to 8 MB each.

## Typed custom fields: PEOPLE-001 acceptance

The approved custom-field interface below is part of PEOPLE-001's required
acceptance. Its status remains missing until implementation and public-door
proof are accepted; this section does not add current evidence.

Define the field in Willow before importing its values. An employee-report
header `custom:<key>` identifies that field. To use a different source header,
set `customColumn_<key>` to its exact column name in the same import bundle.
Set `customEffectiveFrom=YYYY-MM-DD` for the imported values; when omitted it
defaults to today in the employer's time zone. Custom dates remain valid
Gregorian ISO dates regardless of the legacy standard-field date format.
Numbers are exact decimal strings checked against inclusive declared bounds.

The preview must use the shared effective definition versions and reject
invalid values or missing required values without partial native records.
Definition and mapping changes require a fresh review. Applied values retain
their source identity, effective date and definition version; repeat imports
are idempotent. Corrections append immutable versions. Retirement preserves
the old definition and values rather than making their history unreadable.

Schema management requires `people.manage`; writing HR/private values also
requires `people.private`, and writing payroll values also requires `pay.read`.
The owner has all field rights. Classification/sensitivity cannot be changed;
self/manager visibility flags apply only to general fields. Neither imported
values nor historical reads bypass current visibility or grants, and custom
fields never enter the directory or org chart. Strict undo includes custom
values: an untouched import can be reversed, while native edits or later work
depending on those values block destructive undo.

CONNECT-001 and MIGRATE-001/002 require provider mappings to preserve these
same definition, validation, permission, dated-history, retirement, provenance
and guarded-undo guarantees. Rippling report columns use the same custom field
mapping.

## What the preview reports

Active, upcoming and former employment periods; departments and locations to
create; rejected rows with the reason (repeated ids, missing hire dates,
conflicts with people already in Willow, inactive rows without dates, balances
in days, unmapped time-off types, unknown categories or missing files);
managers not in the export; unknowns per person (work email, private details,
employment type, department, location, manager, schedule, pay); and gaps:
fields BambooHR leaves out for users who cannot see them, missing former
employees (reports default to active people), schedules and payroll
identifiers, which are not part of these fields, and a missing record-table file.

Missing or unreadable hire dates reject the whole employee row, so they create
neither a person nor employment. Counts distinguish native entity writes from
source records processed: person and employment are separate source records,
as are departments, locations, history rows, balances, documents and table rows. A source
record can use an existing department/location without writing it. History
reports source records processed; six native writes from eight source records
therefore remains eight source records after completion.

## Re-import and undo

Importing the same export again adds nothing. To compare a changed export,
select catch-up (or plan with `catchup:true`): the shared door previews additions,
replacements, unchanged and absent rows. Absent rows remain; an imported row
edited or built on in Willow is not overwritten. Undo a catch-up before its
baseline; it restores the baseline's values. **Undo** removes an untouched
baseline completely (people, employment, balances, documents and created
departments/locations). Once anything was edited or built on — a signed-off
balance, leave request, later terms change, case, payroll handoff, new document
version or linked sign-in — Willow refuses before starting and lists the
records. Reverse those in Willow first; a signed-off opening is a ledger entry
and stays. Blockers name the person/account or record and link to the person’s
record; signed-off openings explicitly explain that the permanent ledger
prevents undo. Existing pre-door imports remain in history with owner undo; no
separate importer can create or apply them.

## HiBob General report CSV

The [HiBob General report CSV path](docs/move-in.md#move-in-from-hibob) is
available through the signed-in owner's form and operator API. Use
`X-Import-Source: hibob` with the employee bundle and custom-field options.
The plan reports discarded values and unmapped columns. Original report bytes
remain in private import custody under the same screening and erasure rules.

## Not yet

Personio company export ZIPs, HiBob People API JSON, and an authenticated
BambooHR Datasets adapter are later. The
[Northstar Works fixture](tests/willow/fixtures/bamboohr/README.md) uses
BambooHR's published JSON shapes and invented people.
