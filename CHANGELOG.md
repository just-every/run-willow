# Changes

## 0.1.6 (27 Dec 2026)

Request or correct part-day leave within one continuous local workday. Willow deducts the booked minutes and shows actual overlap in the shared calendar. Existing whole-day calculations remain usable.

Keep rer 0.2.245 and existing installation settings. No new migrations.

To go back, serve v0.1.5 again on the same data and settings. Requests, booked minutes, balances and history stay. v0.1.5 shows part-day leave by date and hours only. It hides the start and end times, no longer shows whether two absences overlap, and calculates every new request as full days. Do not request or correct part-day leave there.

## 0.1.5 (12 Dec 2026)

- Business can verify the active owner and revoke individual agent tokens. Owners can open Willow from the welcome page and include a staff announcement during setup.
- The deployment smoke check can confirm mail is off or check the configured sender. It sends no message to an unverified owner mailbox.
- The public startup journey checks private timesheets, Texas new hires, preboarding, leave previews and current and retained tax forms with synthetic employees.
- Use rer 0.2.245 so the native owner link follows Willow’s sign-in destination in preview and demo. When updating from 0.1.3, back up first and rehearse migrations 0124 through 0126 on a restored copy. The unpublished 0.1.4 tag used the same migrations. Skip any already recorded in the ledger and preserve all unexpired token denials.

## 0.1.4 (12 Dec 2026)

- Business can verify the active owner and revoke one agent token at a time. Signed-in owners can open Willow from the welcome page.
- Run Willow with rer 0.2.240 and the matching shared company agent door. Agents use the declared tools for permitted people records, pending joiner plans and manual hiring.
- Set up a company from private answers. The owner opens the branded workspace and staff can read the supplied first announcement after sign-in.
- Follow the inherited agent instructions to adapt Willow, run the affected journeys and rehearse a later release on restored data.

## 0.1.3 (2 Dec 2026)

- rer 0.2.177: setup finishes inside an agent sandbox that refuses ps

## 0.1.2 — 2026-11-30

- Release carries the site bundle.

## 0.1.1 — 2026-11-26

Willow keeps one employer's people register, employment history, leave ledger and joiner, mover and leaver work, and hands accurate changes to the payroll provider you already use. This release follows the 0.1.0 source release and runs on `@runeditrun/rer` 0.2.134.

### What changed since 0.1.0

- **Hosted installation.** A reproducible Worker artifact, a digest-bound setup form and deployment specification, and optional relay or direct email-provider configuration. A Business can run Willow with mail off; the owner signs in with a one-time link.
- **People work.** Custom fields and record tables, change requests and approvals, date alerts, self-service, leave policies, compensation records, surveys, performance reviews and goals, hiring, preboarding, training and native document signing.
- **Access and integrations.** Access levels and delegation, field rights, API credentials and OAuth clients, webhooks, Okta provisioning and an agent door for declared Willow jobs.
- **Your data stays yours.** Owner export and restore keep the archive identity and applied migration bytes; erasure covers applicants and preboarding records.

### Upgrading

Keep an export made with 0.1.0 and apply only forward migrations with `rer setup`; every migration added since 0.1.0 is listed in RELEASE.json. Configure hosted email, or leave mail off, before inviting members.
