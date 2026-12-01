# Adapting Willow

The editable source is [just-every/run-willow](https://github.com/just-every/run-willow).
Start with [README.md](README.md) and [AGENTS.md](AGENTS.md) for local commands,
layout and the JSON action surface. Read [CONTRACT.md](CONTRACT.md),
[ACCEPTANCE.md](ACCEPTANCE.md) and the installation's recorded requirements
before changing behavior.

You may change all MIT source to fit the employer's needs. Preserve the owner's
customizations and data, private-field permissions, effective-dated employment,
append-only leave ledger, reviewed payroll handoff and import/restore guarantees.
A changed guarantee needs an explicit requirement and matching proof; never
hide a failure with fabricated providers or fallback application behavior.

Keep applied migrations unchanged and add forward migrations for schema changes.
Before upgrading, stop dev and preview, make a private export and retain the
release that made it. Restore on that release before upgrading in place; see
[OPERATIONS.md](OPERATIONS.md) and [ACCEPTANCE.md](ACCEPTANCE.md).

Keep credentials in private runtime settings. Do not commit employee data,
exports, local evidence or provider secrets. Optional connections start off;
read [CONNECTIONS.md](CONNECTIONS.md) before enabling them. Payroll calculation,
tax and payments remain with the payroll provider.

## Brand the installed app

Set `name` and `primaryColor` in [src/branding.json](src/branding.json). These
are also the defaults for `APP_NAME` and `PRIMARY_COLOR` in the private
`rer setup --answers` file. The colour is a six-digit hex value. Choose a
dark accent that is readable as text on light backgrounds. Add optional
`welcomeText` for a one-line introduction on Home. Stop dev before changing
the file, then re-run dev to load it. Setup updates the name and colour while
preserving that introduction. Commit the public brand settings if this is
the employer's edition, or keep them in the example directory and apply them
only in a demo checkout.

The Lobby, sign-in and app use this name and accent. The name on Home comes
from **Your employer** in the app, where the owner also sets the time zone,
country and currency. The public Willow run site has its own content and
theme in `src/site/` and `public/site/`.

## Add a field and find its records

1. As owner or HR, open **Settings → Custom fields → Create a field**. Choose
   the key and classification carefully because both are permanent. Set its
   type, label, effective date, validation and visibility. A required field
   applies to new joiners from the effective date. For an existing person,
   record the value from **Custom fields** on their profile.
2. In **People → Start a joiner**, set **Start date for custom fields** and
   choose **Preview required fields** if the start date crosses a definition
   change. Then fill in the field and start the joiner. The field appears on
   the new profile according to the reader's permissions.
3. In **Reports**, choose **Build and schedule a report** and create a
   report with the new field as a column. Open it to list the values, use
   **Search report rows** to find a displayed value, and use the CSV or XLSX
   links to download the matches. For a select field, the report and export
   use the stored option value. The general People directory and org chart
   expose standard directory details only.

Agents use `customField.define` with `{ definition: { key, label,
classification, type, effectiveFrom, required, employeeRead, managerRead,
retired, validation } }`. Send a typed `customValues` object with
`joiner.start`, keyed by field key. Use `report.save` with the column
`custom.KEY`, then `GET /api/willow/custom-reports/ID?q=VALUE` or
`GET /app/reports/custom/ID.csv?q=VALUE`. Omit `q` for the complete report.
Use a signed-in session and send an `Origin` header matching the app origin
on JSON writes. See [AGENTS.md](AGENTS.md#agents-operating-willow) for the
request conventions and [the example](examples/kettle-and-crumb/workspace.json)
for complete payloads.

## Change a workflow

In **Settings → Lifecycle templates**, create the relevant starter, change
or leaver checklist, or choose **Revise existing workflow** to version an
active one. Use calendar-day offsets from the case date, including negative
numbers for work before that date. Save the draft, select **Review publication**
and publish the reviewed version. Select the active template when opening a
case. Its tasks use the manager and employment details for the case date,
and existing cases retain their original template version.

The JSON sequence is `template.create`, then `template.preview` with
`{ template: id }`, then `template.publish` with `{ review: id }` using
the preview's ID. If another audited action intervenes, take a fresh preview.

## Verify the adaptation

Use the documented verification commands for affected flows and report the
result and remaining limits. Local fixture coverage does not establish hosted
operation, real provider delivery or a reconciled payroll handoff. Keep source
integrity current by staging intentional source additions before running
`node scripts/edition-authoring/cli.mjs lock`, then run its `check` command.
Run `rer verify` from the checkout after stopping dev and preview. For
field, workflow or report changes, the matching built-Worker proofs are
`node tests/willow/custom-fields.mjs`, `node tests/willow/workflows.mjs`
and `node tests/willow/custom-reports.mjs` after `rer build`.
Do not overwrite local work
when adopting upstream changes.
