# Willow: agent instructions

Willow is a Run Edit Run seed at just-every/run-willow with the run site run-willow.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## About Willow

## Work on Willow

- For company setup, pass `company.name`, `company.timeZone`, `company.locale` and
  `company.currency` in the private answers. `company.country` overrides the locale's
  region. Optional `company.about` becomes a staff announcement on `/app`.
  Supply text approved for all signed-in staff. See [setup](docs/getting-started.md).
- Use the signed-in owner's `/app/import` for supported source data. Review and
  reconcile the plan and use the same history for Undo. See [IMPORTING.md](IMPORTING.md).
- Keep WIL-01–21, the expanded clause IDs, and current evidence in [CONTRACT.md](CONTRACT.md).
  Run `node scripts/willow/contract-docs.mjs write CLAUSE` and the matching
  `check` after editing a clause. Regenerate the edition lock last with
  `node scripts/edition-authoring/cli.mjs lock`.
- Every native GET door is declared in `src/willow/doors.ts`. Read private data
  through `personView` and the access facets. Use explicit live grants, per-person
  scopes and transaction fences. Manager rank grants no authority. See
  [FIELD-AUTHORITY.md](FIELD-AUTHORITY.md) and [API.md](API.md).
- Preserve effective-dated employment versions, append-only leave, reviewed
  payroll handoffs, and the audit and restore boundaries. Payroll providers
  calculate and pay. Require assignee evidence for external work.
- Keep provider secrets in runtime bindings. Model calls carry only approved
  structural context, never raw user text or private records. Fixed mail
  notices carry no free text. See [CONNECTIONS.md](CONNECTIONS.md).
- The [agent door](docs/AGENT-DOOR.md) uses live Willow grants, and HR decides
  pending plans. Keep the declared tests and the restore pause and revocation.
- Use public-door journeys with fakes at provider edges. Keep the recorded
  count in `test-budget.json` in sync with `node scripts/check-test-budget.mjs --count`.

Lander-Regenerate: node scripts/willow/contract-docs.mjs write BASE-AGENT-001 BASE-AGENT-002 BASE-AGENT-003 BASE-AGENT-004 BASE-AGENT-005 BASE-AGENT-006 BASE-AGENT-007 BASE-AGENT-008 BASE-AGENT-009 BASE-AGENT-010 BASE-AGENT-011 BASE-AGENT-012 BASE-AGENT-013
