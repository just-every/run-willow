# Juniper Legal

Juniper Legal is a fictional 25-lawyer Toronto employment-law firm. Its
lawyers work in Workplace Investigations and Employment Litigation. A
practice coordinator in Firm Operations needs the Investigations staffing
roster. The coordinator has no direct reports and needs neither HR nor
payroll permissions. The two lawyer and one coordinator records below are
enough to rehearse the setup and verify the boundary.

## Apply the example in a separate checkout

After installing Willow's dependencies, copy this directory's
`branding.json` over `src/branding.json` in your adapted checkout. Keep the
branding in your adapted source history and refresh the source lock after
staging. Use an invented owner mailbox locally and finish setup.

```sh
cp examples/juniper-legal/branding.json src/branding.json
git add src/branding.json
node scripts/edition-authoring/cli.mjs lock
git add sources.lock.json
rer setup --owner-email owner@juniper-legal.test
rer dev
```

Open the owner's private sign-in link and confirm **Finish setup** if prompted.
The installed branding supplies the name and deep green accent to the
sign-in experience. Set the employer to **Juniper Legal**, **America/Toronto**,
**CA**, **CAD**. On Home, open **Manage announcements and company files**.
Publish a pinned announcement for everyone called **Welcome to Juniper Legal**
with this wording:

> Use this hub for staffing, leave and onboarding. Record conflicts clearance
> in the firm's conflicts register. Enter only the clearance reference here.
> Keep client and matter details in the firm's matter system.

In Settings, create a Toronto location with the **America/Toronto** time zone,
a schedule of eight hours Monday through Friday, and the three departments
listed above. Department is the practice-group category. It already has an
effective-dated place in employment terms, a directory column and filter, and
an export column. This example uses those features without a schema change.

## Publish and use the workflow

Create **Toronto hire — conflicts clearance** under **Settings → Lifecycle
templates** as a Joiner workflow. Add an HR task **Record conflicts clearance
reference**, enter `-3` in **Due (days after the start, end or change date;
negative for before)**, and set **Needs evidence** to **Yes**.
Add an Employee task **Read the confidentiality and intake protocol**, due
on the start date. Save it, review the draft and publish the reviewed version
before starting a joiner. Use the new template whenever onboarding a Toronto
hire. Cases keep the template version they started with.

Start these invented joiners on a recent date in the past. Select the published
Toronto hire workflow, full-time employment, the Toronto location and the
weekday schedule for each.

| Name | Job title | Department | Work email |
| --- | --- | --- | --- |
| Maya Chen | Investigations Counsel | Workplace Investigations | maya@juniper-legal.test |
| Owen Reid | Litigation Associate | Employment Litigation | owen@juniper-legal.test |
| Nora Singh | Practice Coordinator | Firm Operations | nora@juniper-legal.test |

Open Maya's case. Check that the HR task is due three days before her start
date and attempts to complete it without evidence are refused. Record a
synthetic reference such as `DEMO-CLEARANCE-001`. For a recovery sample, add
a private HR document category through Settings. Leave subject and manager
visibility off, then upload an invented clearance receipt to Maya's profile.

## Find and export the practice group

On **People**, confirm Maya's department in the directory. Search
`Workplace Investigations` or enter it in the **Department** filter. The
filtered list should contain Maya and exclude Owen and Nora. Open **Export
employee records**, select **Organization**, keep only **Name** and **Department**, and
download CSV or XLSX. Check both the department value and the filtered row
count. The download uses the directory filter still in effect.

## Let the coordinator use the roster

From **Reports → Custom reports** save **Investigations staffing** with Name,
Job title and Department, and enter Workplace Investigations as the report's
department. Save an **All practice groups** report separately, for the owner.
On Nora's person page, choose **Give access**. Follow the [saved report access
guide](../../docs/access.md#give-someone-one-saved-report) to assign a named
level with the Investigations report, Group scope limited to the Workplace
Investigations department, and no broad permissions.

Sign in as Nora in a separate browser profile using
`rer dev --as nora@juniper-legal.test`. **Saved reports** should show only the
Investigations staffing report. Confirm its page and CSV contain Maya and omit
Owen. Open the owner report's URL, an organization-scope employee export, the
private receipt's URL, and Payroll directly. Check that the app denies those
requests. Nora should still be able to use her own record and read the pinned
announcement.

An agent can use the same JSON actions. `department.create` returns the ID
to pass as `departmentId` to `joiner.start`. Search with
`GET /api/willow/people?department=Workplace%20Investigations`. Pass that
same filter to `/app/exports/employees.csv` with `scope=organization` and
`fields=name,department`. For the welcome announcement, send
`audience: {"kind":"everyone"}` to `company.announce` with its title,
body, start date (`startsOn`) and `pinned: true`.

`report.save` takes a `definition` object. For the Investigations roster, use
`{"name":"Investigations staffing","columns":["name","jobTitle","department"],"department":"Workplace Investigations","asOf":"today"}`
as the definition. Give Nora access with `access.give`, passing her person ID
as `person`. Substitute the returned report and member IDs in the plans
below.

Submit this plan to `level.preview`.

```json
{
  "kind": "level",
  "name": "Investigations staffing coordinator",
  "permissions": [],
  "reports": ["REPORT_ID"],
  "scope": {"kind": "group", "dimensions": {"department": ["DEPARTMENT_ID"]}}
}
```

Apply that review with `level.apply` and `{"review":"REVIEW_ID"}`. Use
`level.preview` again with
`{"kind":"assignment","member":"MEMBER_ID","levels":["LEVEL_ID"]}`
and apply the second review. Read the roster as Nora at
`GET /api/willow/custom-reports/REPORT_ID`.

## Rehearse recovery and upgrade

Follow [Back up and restore](../../docs/backup.md) with this data. Record the
adapted commit containing the branding. Compare the portable contents of the
backup and the fresh restore before signing in. After setup, check the welcome
copy, practice group, workflow evidence, exact receipt bytes, and Nora's
access again. Keep the company data in the archive and the brand in your
adapted source history.

For a release merge rehearsal, start a disposable checkout at `v0.1.1`,
apply the branding from this directory, and commit it with the regenerated
lock. Set up the example, back it up, then merge `v0.1.2` using the [upgrade
guide](../../UPGRADING.md). Both releases have the same migration set. The
branding and generated lock merge cleanly for this recipe. Run setup in
place and repeat the owner and coordinator checks.

Both tags predate local sign-in recovery for restored work mailboxes. The
in-place upgrade can use a coordinator who already signed in before backup.
For a fresh restore followed by local coordinator sign-in, use an adapted
revision that includes the recovery fix.

To exercise a conflict, try the merge in a second disposable copy where
you also committed a private `package.json` version such as
`0.1.1-juniper.1` and refreshed the lock. Both files conflict with
`v0.1.2`. Resolve the version to the upstream release's value, retain the
Juniper branding, and regenerate the lock from the staged merge.
