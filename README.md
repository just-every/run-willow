<img src="public/brand/mark.svg" alt="Willow's lantern mark" width="48">

# Willow

Willow keeps one employer's people register, employment history, leave ledger
and joiner, mover and leaver work, and hands accurate changes to the payroll
provider you already use. Optional connections add notices, OIDC sign-in and
checklist drafts.

Source: [just-every/run-willow](https://github.com/just-every/run-willow).
The site is at [run-willow.com](https://run-willow.com); its [Run page](https://run-willow.com/run) shows the same install path below.
See [ACCEPTANCE.md](ACCEPTANCE.md) for validation boundaries and owner trials.

## Run it locally

Git is required; the installer brings Node and rer selects the checkout's pinned
pnpm. One line installs rer, clones Willow into `run-willow` and starts it:

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-willow
```

Already have Node 22 or later? This is the alternative:

```sh
npx -y @runeditrun/rer dev just-every/run-willow
```

If you already cloned Willow, install the launcher without a repository
argument and run the remaining commands from your checkout:

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- install
export PATH="$HOME/.local/bin:$PATH"
rer install
rer setup --owner-email you@example.com
rer dev
```

For the commands below, first put the installer’s launcher on this terminal’s
PATH. Repeat this in each new terminal, or use `$HOME/.local/bin/rer` wherever
these guides say `rer`:

```sh
export PATH="$HOME/.local/bin:$PATH"
cd run-willow
rer dev
```

To supply the real owner mailbox before the first start, install without
starting Willow, then run setup from the checkout:

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- install just-every/run-willow
export PATH="$HOME/.local/bin:$PATH"
cd run-willow
rer setup --owner-email you@example.com
rer dev
```

`rer dev` also bootstraps a fresh checkout without prompting, using a local
owner at `owner@<checkout-name>.test` and the manifest's local defaults. Run
`rer setup` first when you want to supply the real owner mailbox.

`setup` builds the app, applies every local migration, claims the first owner
and prepares one-click local sign-in with mail silently suppressed; it exits
with nothing running. Use the setup prompt instead of `--owner-email` to enter
the real owner mailbox, or pass a private mode-0600 answers file inside the
checkout: `rer setup --answers exports/answers.json --non-interactive`
with `{"OWNER_EMAIL":"you@example.com"}`. No external email is sent; nothing
needs a provider account.

After `RER_READY`, `dev` prints `RER_SIGNED_IN` and `RER_OPEN URL`. Open that
URL on this computer: Willow opens signed in as the owner, confirms first-run
at `/setup`, then asks for the employer. The human-readable “Open your app,
already signed in” message contains the same credential as `RER_OPEN`. Keep
both out of shared logs. Try
the other roles with dev personas, each a real local member:

```sh
rer dev --as hr        # Alex Rivers: HR (people, private details, documents, leave, reports, audit)
rer dev --as payroll   # Casey Moore: pay and payroll handoff
rer dev --as it        # Riley Chen: IT lifecycle tasks
rer dev --as manager   # Jordan Lee: no permissions; a manager once HR links a person
rer dev --as employee  # Sam Patel: no permissions; an employee once HR links a person
```

A persona becomes someone's manager or an employee when HR records a person
with the persona's work email (`manager@dev.localhost`, `employee@dev.localhost`)
and presses **Give access** on that person. With `dev` already running, these
print a fresh `RER_OPEN` for that persona and exit. The legacy `dev --login`
flag uses the same automatic sign-in; it does not open an email outbox. Stop `dev` with
`rer dev --stop` or Ctrl-C, and stop `preview` with
`rer preview --stop` before build, verification or deployment dry runs.

```sh
rer verify                                   # checks, build, typecheck, email-link and flow proofs
rer reset --yes                              # removes local data, owner and settings
rer export --output exports/installation.rer # every Willow table and stored document
rer import --input exports/installation.rer --yes  # into an empty checkout only
rer deploy --dry-run                         # validates and builds; no provider request
rer describe                                 # the commands and flags this checkout supports
```

Reset is destructive: export first if you want the data back. An export holds
private employee data: keep it owner-only and never inside `public/` (export
refuses that destination and a build refuses to ship an archive). Import needs an empty destination and explicit
confirmation; after it, run `setup` and sign in again (sessions and credentials
never travel in an archive). Active members request new email links through the
normal sign-in page; their member/person IDs and grants survive, and HR sign-in
authority follows the restored people.manage grant. Ended members stay denied.
An export restores with the Willow release that made it. Before upgrading, keep
a private export and retain that release for recovery. To move to a new release,
upgrade the existing installation in place with `rer install` and `rer setup`.
If recovery is needed, restore the export on its original release first, then
upgrade that installation in place. Existing inactive sign-in identities are never
reactivated by recovery. A Business can prepare a deploy with email off using
`MAIL_PROVIDER=none rer deploy --dry-run`. A real deploy uses the Business's own
Cloudflare account. With email off, the owner runs `rer signin` from the checkout
that deployed Willow with its Cloudflare credentials. Email sign-in, invitations
and notices require a provider. See [Deployment](OPERATIONS.md#deployment).
Willow pins Node 22.20.0 and pnpm 10.12.4. If rer cannot download either
pin, and this computer can reach the npm registry, install both in a private
tool directory outside the checkout and put them first on PATH:

```sh
npm install --prefix "$HOME/.local/share/willow-toolchain" --no-save node@22.20.0 pnpm@10.12.4
export PATH="$HOME/.local/share/willow-toolchain/node_modules/.bin:$HOME/.local/bin:$PATH"
node --version
pnpm --version
rer install
```

Then resume with `rer setup` and `rer dev` in your checkout. Use the pinned
tool directory on PATH in each terminal where you run Willow. For a different
Willow release, read its exact pins from `.node-version` and the
`packageManager` field of `package.json`.

### Headless Linux setup

Setup and dev check owner sign-in with Playwright's pinned Chromium headless
shell, even on computers that have a system browser. To provision it
explicitly, run this after `rer install`:

```sh
rer run browser:install
```

In Linux containers where PID 1 leaves exited Worker processes unreaped,
setup can report “Your application is running locally failed (Error)” after
migrations and the owner claim. Run setup under the included subreaper with
Python 3.9 or later:

```sh
python3 scripts/willow/reap-subprocesses.py rer setup --owner-email you@example.com --non-interactive
```

On a retry, use the same owner and answers to keep the existing records.
After `RER_SETUP_READY`, keep the dev server under the same subreaper and
press Ctrl-C to stop it:

```sh
python3 scripts/willow/reap-subprocesses.py rer dev --foreground
```

`RUN-LOCALLY.md` and `SEED-COMMAND-CONTRACT.md` are shared Base
references. Their captured-mail and legacy `--login` instructions are stale;
use the local sign-in steps above and [Getting started](docs/getting-started.md).

## What a person can do

- **Owner:** sets up the employer, approves leave policy versions, sets every
  member's permissions and holds them all; reviews and applies the BambooHR move-in.
- **HR (people.manage and the HR bundle):** adds locations, departments,
  working schedules, document categories and versioned joiner/mover/leaver
  templates; starts joiners and rehires, schedules effective-dated changes,
  records leavers; gives and ends access; previews exactly what any member sees
  about any person; stores private documents; opens leave accounts and signs
  off opening balances; prepares BambooHR exports for the owner to move in; approves
  proposals prepared by the owner's agent; reads summaries and the audit trail.
- **Payroll (pay.read, payroll.handoff):** prepares a change batch per pay
  period, resolves exceptions, exports the CSV once and records the provider's
  acknowledgement.
- **IT (it.tasks):** completes account and device tasks with evidence.
- **Manager (no permission needed):** sees their team's work details and leave
  dates, decides routed leave requests without seeing confidential reasons,
  completes manager tasks and reads team summaries — never pay or private
  details.
- **Employee:** keeps their own private details, requests leave calculated from
  their working schedule, reads documents shared with them and acknowledges
  receipt (not a signature), and completes their own joiner tasks.

## Moving in

The first move-in kit reads a BambooHR employee report (CSV or Excel, by
BambooHR's documented field names), a time-off balance CSV and a documents ZIP.
The preview writes nothing; apply is bound to the reviewed preview; balances
arrive as proposals to sign off; undo removes an untouched import and refuses
once anything was built on it. See [IMPORTING.md](IMPORTING.md) and the
[cutover checklist](FIELD-AUTHORITY.md#cutover-checklist).

## Documents

[CONTRACT.md](CONTRACT.md) — clauses and proofs. [ACCEPTANCE.md](ACCEPTANCE.md) —
release scope, verification and owner trials. [AGENTS.md](AGENTS.md) — how
to change Willow, including its JSON API for agents. [FIELD-AUTHORITY.md](FIELD-AUTHORITY.md)
— which system owns each field, and the cutover checklist. [IMPORTING.md](IMPORTING.md)
— move-in file shapes. [OPERATIONS.md](OPERATIONS.md) — data custody and
deployment. Schema: `migrations/core/0006_willow.sql`. Licence: MIT
([LICENSE](LICENSE)); its fonts are under the SIL Open Font License
([public/fonts](public/fonts/README.md)).

Payroll drafts are bound to the payroll source values reviewed when drafted.
Changing those sources before export requires discarding the draft and reviewing
a fresh one; the comparison and handoff commit atomically. Drafts created by an
earlier release lack that source fence and must also be recreated.

## Run site and docs

An installed Willow answers `/` with the shared Lobby (Sign in, or Finish setup
before the owner's claim). The public homepage is the run site,
run-willow.com: `rer build --site` writes it to `dist/site` from
`src/site/pages.tsx` — the homepage (`src/site/landing`, tokens in
`public/site/theme.css`), the Run page and the
owner guides at `/docs`, rendered from `docs/*.md` in the order `docs/site.json`
lists them. `rer dev` serves it locally as `RER_SITE`. Edit a guide in `docs/`;
a broken docs link fails the build.

## Adapt Willow for an employer

The [adaptation guide](AGENTS.consumer.md#day-one-adaptation) shows where to set
branding and employee-facing copy, add a searchable custom field and publish
an onboarding workflow. The [Brightpath Physio example](examples/brightpath-physio/README.md)
applies those steps to a fictional four-clinic employer.

## Optional connections

The owner opens **Connections** to enable notices, link optional OIDC or
select a model. All three begin off. Tasks, decisions and mapped CSV handoff
remain useful without provider accounts. See [CONNECTIONS.md](CONNECTIONS.md) for
runtime bindings, activation, failure handling and proof commands.

Payroll now requires an explicit owner mapping on the Payroll page. Map each
generic field to its target heading and order, or enter ADP RUN Time Sheet
Import codes from the provider reports. Draft the batch, resolve exceptions,
preview the actual file, then export. Changed sources require a fresh batch;
changed mappings require another preview. Exported bytes remain fixed.
