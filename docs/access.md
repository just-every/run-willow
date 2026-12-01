Willow shows each member only what their permissions allow, and every permission is explicit. The owner holds them all and sets everyone else's on **Access**.

## Permissions

| Permission | What it allows |
| --- | --- |
| Manage people, employment and lifecycle | Joiners, changes, leavers, templates, access and move-in |
| Read private contact details | Personal email, phone, home address, date of birth, emergency contact |
| Read compensation | Pay in employment terms and summaries |
| Manage leave policies, balances and confidential reasons | Policies, opening balances, accruals and reasons |
| Prepare and hand off payroll changes | Payroll batches and exports |
| Read every private document category | All private documents, whatever their category |
| Read organization-wide summaries | Headcount, movements, leave taken and lifecycle work |
| Receive IT lifecycle tasks | Account and device tasks |
| Read the audit trail | Every change and every private read |

The **HR**, **payroll** and **IT** bundles grant the usual sets in one step; each permission still shows on its own.

## What managers see

Managing someone needs no permission: a manager sees their team's work details and leave dates, decides their leave and completes manager tasks. They never see their team's pay, private contact details or confidential reasons. An employee sees their own record, leave and documents shared with them.

## Preview what anyone sees

Under **Preview what a member sees**, pick a member and a person and press **Preview**. Willow lists each part of the record (directory, employment history, payroll identifiers, private contact details, compensation, leave, confidential reasons, cases and private documents) with **Yes** or **No** for that member. Open **Readable record (your access applies)** for the permitted names, dates and values. The preview intersects their access with yours: it never reveals a value withheld from you.

## Give and end access

On a person's page, **Give access** lets them sign in with their work email; **End access** stops it at once. Every read of someone else's private details, pay, confidential reasons and documents is written to the **Audit trail**.

## Give someone one saved report

Give the teammate access from their person record using their work mailbox.
Check their direct grants and existing levels first. Grants combine, and a
narrow level does not subtract access that the person already has.

1. As owner, open **Reports → Custom reports** and save a report with the
   columns they need.
2. In **Access → Named access levels → Create a level**, select that report
   under **Read selected reports**. Leave the general permissions unchecked
   for a report-only level. Use **Scope → Group** and select the department
   under **Group: departments** to limit its rows, or use **Everyone** if all
   employees should be included. Press **Review level**, check the impact and
   press **Apply reviewed change**.
3. Under **Assign levels**, select the teammate and the entire set of levels
   they should keep. Press **Review assignment**, check added and removed
   grants, and apply. The assignment replaces the selected member's previous
   set of levels. The separate member-permissions form replaces direct grants
   and clears level assignments.
4. Open a separate browser profile and sign in as the teammate. Locally, run
   `rer dev --as teammate@example.com` and open its private sign-in link in
   that profile. In a hosted installation with outbound mail configured, use
   the teammate's fresh email link.

After a local archive restore, have the owner finish setup before starting the
teammate's new session. Willow uses the restored active member record to make
the work mailbox available to local sign-in.

The teammate opens **Saved reports** and can read and download the assigned
report within the configured scope. The report applies their current field
permissions, even when its author can see more. Other roster and self-service
rights come from the member's existing grants and relationships. Test with a
known person inside and outside the scope, an unassigned report, an
organization-wide employee download, and a private document. Test those
direct links as the teammate as well as checking the navigation. Use the
owner's visibility preview to check person facets. Report access needs the
teammate's actual session.
