# Brightpath Physio

Brightpath is a fictional group of four Leeds clinics with 30 practitioners
across musculoskeletal, sports, neurological and pelvic health physiotherapy.
This example gives the staff workspace a teal accent and clinic wording,
records a primary clinical specialty for each practitioner, and gives HR a
registration check due two days before a practitioner's start.

## Set up a local trial

Follow [Run it locally](../../README.md#run-it-locally) through installation
and Chromium provisioning in a fresh checkout. From its root run:

```sh
install -d -m 700 exports
install -m 600 examples/brightpath-physio/branding.json exports/brightpath-answers.json
rer setup --answers exports/brightpath-answers.json --owner-email owner@example.com --non-interactive
rer dev
```

On Linux containers that cannot reap local Worker processes, prefix the
`rer setup` command with `python3 scripts/willow/reap-subprocesses.py`.
Use the same wrapper with `rer dev --foreground`. See
[Headless Linux setup](../../README.md#headless-linux-setup).

Open the private owner entry on the machine running Willow. Confirm setup.
The sign-in and in-app title use **Brightpath Physio** and the accent is
teal (`#176b63`). Setup writes the branding to local source files. If this
becomes your own maintained derivative, regenerate the source lock as
described in the [adaptation guide](../../AGENTS.consumer.md#day-one-adaptation).

## Apply the employer configuration

The values and public action payloads are in [configure.mjs](configure.mjs).
From a signed-in owner client, call `configureBrightpath(api)` after confirming
setup and before configuring an employer. The client takes `api(path, body?)`
and uses the [Willow JSON surface](../../AGENTS.md#agents-operating-willow).
Each action commits independently. If a step fails, inspect the installation
and continue from the first missing setting in the UI.

You can also enter the settings in Willow:

1. Configure **Brightpath Physio**, `Europe/London`, `GB` and `GBP`. In
   **Settings → Locations**, add Leeds City Centre, Headingley, Chapel
   Allerton and Horsforth, all with the same time zone. On **Home**, open
   **Manage announcements and company files**. Publish the pinned welcome
   note from `configure.mjs` to Everyone.
2. In **Settings → Manage custom fields**, define **Clinical specialty**
   (`clinical_specialty`). Use a required General select field, with an
   effective date at or before today's hires. Enable employee and manager
   reading and use the option keys and labels in the example.
3. Create **Practitioner onboarding** in
   **Settings → Lifecycle templates**. Require a work email. Assign
   **Verify HCPC registration** to HR at day −2 and require evidence.
   Assign **Complete clinic induction** to the employee at day 0. Review
   and publish. Start two fictional joiners on **People** with different
   specialties and select this template for both.

In the directory, select **Clinical specialty** and leave the value blank to
see its column. Search for **Sports rehabilitation** to narrow the list. Open
**Export employee records** and download the CSV. Its
`custom.clinical_specialty` column holds the option key, e.g. `sports_rehab`.
Open the joiner case to see its HR verification task and due date. Closing it
requires evidence, such as a registration-check reference and date.

## Run the proof

From a generic checkout, stop dev and run:

```sh
rer build
node examples/brightpath-physio/prove.mjs
```

The proof uses a disposable local database and two fictional hires. It drives
the same action, page and export doors as the trial above.
