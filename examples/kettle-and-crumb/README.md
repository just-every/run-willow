# Kettle & Crumb

Kettle & Crumb is a fictional Auckland bakery. Its bakehouse supplies a shop
counter and a wholesale team serving 40 cafés. The owner needs to distinguish
those three work streams and give every starter a food-safety induction.

Use a fresh Willow checkout and follow the
[existing-checkout setup steps](../../README.md#run-it-locally). Before
`rer setup`, apply the example's public branding from the checkout root.

```sh
cp examples/kettle-and-crumb/branding.json src/branding.json
node scripts/edition-authoring/cli.mjs lock
rer setup --owner-email owner@kettleandcrumb.test --non-interactive
rer dev
```

Use the private owner link to confirm setup. Enter **Kettle & Crumb**,
**Pacific/Auckland**, **NZ** and **NZD** under **Your employer**. The Lobby,
sign-in and app use the bakery's name and burnt-orange accent. Home includes
the welcome line from the branding file.

1. In **Settings → Custom fields → Create a field**, set key
   `production_stream`, label **Production stream**, classification **General**
   and type **Select**. Use today in Auckland as the effective date. Check
   **Required** and allow the person and their current direct manager to read
   it. In **Select choices**, enter `Bakehouse`, `Retail counter` and
   `Wholesale dispatch` on separate lines.
2. In **Settings → Lifecycle templates**, save **Bakery first shift** as a
   Joiner draft. Add the tasks below. Choose **Review publication**, inspect
   the preview, then choose **Publish reviewed workflow**. Assign a real
   manager when opening an operational case so the tasks reach their inbox.

   | Task | Assignee | Calendar days from start | Evidence |
   | --- | --- | --- | --- |
   | Check the employment agreement and first roster | HR | −2 | Required |
   | Assign a shift buddy and confirm the first shift handover | Manager | −1 | Optional |
   | Walk through allergen separation and tray labelling | Manager | 0 | Required |

3. In **People → Start a joiner**, choose **Bakery first shift** and fill in
   **Production stream**. For a smoke test, use the two fictional joiners in
   [workspace.json](workspace.json) and today's start date. Open one resulting
   case and confirm the three assignments, dates and evidence requirements.
4. In **Reports**, choose **Build and schedule a report**. Save **Bakery
   roster by production stream** with Name, Job title and Production stream
   as columns. Use **All permitted people** and `today` for the record date.
   Both joiners should appear. Search for `dispatch`, then download the CSV
   or XLSX. Only the wholesale match appears in those files. Clear the search
   to restore both rows and the full totals.

[workspace.json](workspace.json) provides the same values for the existing
API actions. Send `employer` to `employer.configure`. Add an Auckland
`effectiveFrom` date to `field` and send it as `{ definition: field }` to
`customField.define`. Send `template` to `template.create`, review its
returned ID with `template.preview`, then send the review ID to
`template.publish`. Add the published template ID and Auckland start date to
each joiner before calling `joiner.start`. Send `{ definition: report }` to
`report.save`. Use the [adaptation guide](../../AGENTS.consumer.md) for the
paths, request authentication and available field permissions.
