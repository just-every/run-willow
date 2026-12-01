Willow does not run payroll. Each pay period it gathers every change your payroll provider needs to know about and hands it over exactly once; the provider calculates pay, tax and payments. This page needs **Prepare and hand off payroll changes** and **Read compensation**.

## Choose the file layout

The owner chooses the layout once, on **Payroll** under **Owner layout mapping**:

- **Generic change CSV**: map each Willow field to the column heading and order your provider expects.
- **ADP RUN Time Sheet Import**: enter the company code, pay frequency, rate code and an earnings code for each leave policy, from your ADP reports. This layout carries hours; starts, ends, changes of terms and reversals need the generic layout.

## Prepare a batch

Under **New change batch**, enter the pay period start and end and press **Prepare draft**. The draft gathers every change effective by the period end that has not been handed off yet:

| Change | What it carries |
| --- | --- |
| start | a new employment period, with its role, pay and schedule |
| change | a new version of terms, with each field's old and new value |
| leave | approved leave in hours |
| leave reversal | canceled or corrected leave |
| end | the last day of employment |

**Exceptions** lists anything a change cannot go without, such as a missing payroll identifier, with a link to fix it on the person's page.

## Preview and export

**Preview export file** writes the actual file your provider will receive. Read it, then press **Export this batch**. Export freezes those exact bytes: **Download CSV** always returns the same file, and each change is handed off only once. If the mapping changed after the preview, Willow asks for another preview; if a record behind the batch changed, discard the draft and prepare a fresh one.

When your provider confirms the import, **Record provider acknowledgement** keeps their reference with the batch.

## Check the roster before payday

Open **Pre-payday roster check** from **Payroll** or a change batch and select the pay-period dates. Willow includes every employment record that overlaps those dates. It shows employment status on the last day of the pay period and pay in force on that date or the person's last day of employment, whichever comes first. An employee stays active through their last day.

Use the listed payroll ID to find the person in your provider. Under **Record observation**, enter the date you checked and the employment status, salary or hourly rate, and currency you saw for that pay period. The check shows both sets of values. It stays open while any record differs, lacks pay or a unique payroll ID, or needs a fresh observation. Observations before the period starts or made against superseded Willow records for the selected dates need to be refreshed. The matched result applies to the manual observations for the dates you selected.

The JSON view is `GET /api/willow/payroll/roster?periodStart=YYYY-MM-DD&periodEnd=YYYY-MM-DD`. To record an observation, send `POST /api/willow/payroll.roster.record` with those dates, the row's `period` and `sourceRevision`, its current `evidence.id` as `evidenceRevision` if present, and `observedOn`, `employmentStatus` (`active` or `former`), `payBasis` (`salary` or `hourly`), `payAmount` (a decimal string), and `currency` (a three-letter code).
