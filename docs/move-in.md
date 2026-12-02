The **installation owner** opens **Move in**, selects BambooHR, Rippling or HiBob, reviews the preview and applies the import. HR can prepare the files for the owner. Willow keeps uploads and plans private. People and employment records change when the owner applies the reviewed plan. An untouched import can be undone.

## Rippling

In Rippling **Reports and Dashboards**, create an employee grid report with one row per worker. Add the **Employee** field to enable the **Include Employee ID** download option. Add **Start Date** and **Title**. For legal names, also include **Legal Full Name** or **Legal First Name** and **Legal Last Name**. To bring former employees across, include them in the report filters and add **Employment Status** and **End Date**. Optional columns include **Employee Number**, **Preferred Name**, **Work Email**, **Personal Email**, **Phone Number**, **Home Address**, **Date of Birth**, **Employment Type**, **Department**, **Work Location** and **Manager – Work Email**. Willow links managers by work email within the accepted rows. [Rippling’s report builder](https://developer.rippling.com/documentation/rippling-platform/reports/getting-started) · [Employee report field examples](https://developer.rippling.com/documentation/rippling-platform/reports/joins)

From the report’s **⋯** menu, choose **Download**, select **CSV** and include **Employee ID**. Choose ISO under **Date & time formatting** and leave totals and report configuration details off. Upload the downloaded CSV in Willow under **Move in → Rippling**, leave the date format at **Year-month-day**, then **Preview import** and **Apply import**. The preview lists rejected rows and columns that Willow could not map. For a typed custom field, define it first in Willow and enter the exact report column label under **Custom field columns**. [Rippling’s download options](https://developer.rippling.com/documentation/rippling-platform/reports/sharing#download-a-report)

The CSV covers the people register and one dated employment period per worker. Willow derives active, former and upcoming employment from the dates. The preview identifies unused columns, and Willow keeps the source file in private import custody. A contractor classification needs review in Willow. Pay, leave, documents, job history and lifecycle work require a separate move-in.

## BambooHR files

- **Employee report** (required, `.csv`, `.xlsx` or saved-report `.json`): a BambooHR report with fields such as `id`, `employeeNumber`, `firstName`, `lastName`, `workEmail`, `hireDate`, `terminationDate`, `jobTitle`, `department`, `location`, `supervisorEId`, `payRate`, `payType` and `paidPer`. Columns are matched by BambooHR's field names or their report labels.
- **Saved report JSON** comes from BambooHR's Get Report by ID endpoint. Save the full response, including pagination. Include former employees in the report and choose a page size that covers the whole result. Use CSV or XLSX if the report exceeds 1,000 rows. Unmapped fields appear by row in the preview. [BambooHR saved reports](https://documentation.bamboohr.com/reference/get-report-by-id)
- **Job and compensation history** (optional): upload the BambooHR employee table JSON for `jobInfo` and `compensation`, or equivalent CSVs with employee IDs and effective dates. [BambooHR employee tables](https://documentation.bamboohr.com/reference/get-employee-table-data)
- **Time-off balances** (optional `.csv`): `id`, `timeOffType`, `balance`, `units` (hours) and `asOf`, the cutover date. Each type maps to a Willow leave policy with an approved version.
- **Documents** (optional `.zip`): a `manifest.csv` with `file`, `id`, `category` and `title`, and the files it names. Each category must already exist in Willow.

Choose how dates are written in the files and, if you like, the working schedule for imported employment.

## Preview

**Preview import** is a dry run: no people or employment records change. It shows active, upcoming and former employment periods, the departments and locations it will create, balances to sign off and documents, every rejected row with its reason, people whose manager is not in the export, what will be unknown after the import, and the gaps BambooHR's fields leave out (schedules, emergency contacts and payroll identifiers).

An employee row without a readable hire date is rejected whole, including its person record. The preview names the employee file and the employment and native-record counts as your review reference; Apply remains bound to that exact review.

The preview distinguishes **native records to write** from **source records processed**. Each employee contributes a person and an employment source record; departments, locations, balances, documents and table rows are separate source records. Existing departments and locations need no native write. Import history shows source records processed, so six native writes from eight source records appears as eight source records in history.

## Apply

**Apply import** writes exactly the preview you reviewed. If anything changed since, Willow asks you to preview again. Balances arrive as proposed opening balances for a leave manager to sign off, and documents keep their category's privacy. Importing the same export again adds nothing.

## Undo

**Undo this import** removes an untouched import completely: people, employment, balances, documents and the departments or locations it created. Once anything was built on it (a signed-off balance, a leave request, a later change, a case, a payroll handoff, a new document version or a linked sign-in), undo lists those records so you can reverse them first.

Blockers name the person and account or record and link to it. A signed-off opening balance is a permanent leave ledger entry and cannot be deleted to undo an import. Interrupted Apply and Undo operations keep their reviewed plan; use **Resume** from the import history. **Reconcile** compares the applied records with the reviewed source.

Keep BambooHR read-only until Willow has produced one reconciled [payroll handoff](/docs/payroll).

## Move in from HiBob

In Bob, open **Analytics → Reports**, create a **General report**, and add
**Employee ID**, **First name**, **Surname**, **Start date**, and **Job title**.
Include former workers and their **Termination date** and **Lifecycle status**.
Add **Email**, **Employee Number**, **Department**, **Site**, **Employment
type**, and **Manager’s ID** for work details and reporting lines. **Reports
to** also works when the name matches exactly one accepted worker. Generate
the report and download the English-language CSV directly from Bob. [HiBob report formats](https://apidocs.hibob.com/docs/explore-reports)

In Willow, open **Move in**, choose **HiBob** as the source, and select the CSV.
Choose the date order shown in the report. You can map extra columns to
existing Willow custom fields before selecting **Preview import**. Review the
rejected rows, conflicting values and unmapped columns before choosing **Apply
import**. This brings across people and one dated employment period per worker.
Willow uses start and termination dates to determine employment status. Earlier
terms, pay, leave, documents and other history require separate setup. To review
a later version of the same report, select **Compare with the previous import
(catch-up)**.
