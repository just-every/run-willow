# Adapting Willow

The editable source is [just-every/run-willow](https://github.com/just-every/run-willow).
Start with [README.md](README.md) and [AGENTS.md](AGENTS.md) for local commands,
layout and the JSON action surface. Read [CONTRACT.md](CONTRACT.md),
[ACCEPTANCE.md](ACCEPTANCE.md) and the installation's recorded requirements
before changing behavior.

## Day-one adaptation

Use a fresh checkout and a fictional owner while evaluating the change. Start
with the installation's settings and the signed-in owner interface. The
[Brightpath Physio example](examples/brightpath-physio/README.md) contains
answers and a runnable proof, as well as the equivalent UI steps.

| Need | Extension point |
| --- | --- |
| Workspace name and accent | Put `APP_NAME` and a six-digit hex `PRIMARY_COLOR` in a private `rer setup --answers` file. Setup writes the installed name to `src/branding.json` and the accent tokens to `public/rer-theme.css`, then builds. Stop dev before rerunning setup. These files are source-locked, so regenerate the lock if you intentionally retain branding in your own derivative. |
| Employer name, locale and staff-facing copy | Set the employer name, time zone, country and currency in **Settings** or via `employer.configure`. Use **Home → Manage announcements and company files** or `company.announce` for welcome copy. The public Run site has its own content and theme under `src/site/` and `public/site/`. |
| Data captured at hire and available in a list | Define a general field in **Settings → Custom fields** or with `customField.define`. The JSON `definition` includes `required`, `employeeRead`, `managerRead` and `retired` as explicit booleans. Set its effective date at or before the joiner's start. Required fields are validated at hire. The API takes `customValues: { field_key: value }` on `joiner.start`. For a select field, put the option key in the value and use the option label for display. |
| Search and export | In **People → Directory**, pick a **Custom field** and search its displayed value or exact option key. Leave the value empty to add the column to the list. **Export employee records** carries the search and selects the column. The JSON list uses `directoryField` and `directoryValue`; employee exports take the same search parameters plus `scope` and `fields=custom.field_key`. Each person's current field access applies even when searching historical records. |
| Joiner, mover or leaver workflow | In **Settings → Lifecycle templates**, save a draft, review the plan and publish. Select the published template when starting a case. Agents use `template.create`, `template.preview` and `template.publish` in that order. Preview after the other setup writes because an intervening change invalidates the review. |

Use named business settings and examples to keep your organization's data
and wording together. A small, generic code change is appropriate when a
setting cannot reach an existing surface. Document the extension and prove
it through the same public action and read doors used by the app.

## Preserve installation guarantees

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

Use the documented verification commands for affected flows and report the
result and remaining limits. Local fixture coverage does not establish hosted
operation, real provider delivery or a reconciled payroll handoff. Keep source
integrity current with `node scripts/edition-authoring/cli.mjs lock` after
intentional edits, then run its `check` command. Do not overwrite local work
when adopting upstream changes.

## Keep a local business installation beside the generic seed

Setup with branded answers changes tracked files before building. To keep the
seed's defaults clean while retaining a working installation, start in the
seed checkout and run:

```sh
git worktree add --detach ../willow-local HEAD
cd ../willow-local
rer install
rer run browser:install
```

Run setup and dev from that directory. Its branding, local database and
owner sign-in belong to that installation. Keep the directory when stopping
or restarting. Run the seed's checks and commit the reusable example from
the original checkout. To verify the branded derivative itself, regenerate
and check its own source lock after setup.
