An owner archive preserves Willow's portable installation data. Use it to back
up an installation, rehearse an upgrade, or recover into an empty installation.
For files another product can read, use **People → Export employee records**.
CSV and XLSX contain the chosen fields. The ZIP can also include selected
histories and original documents, subject to the current member's access.
Keep the owner archive as well when leaving Willow. It preserves employer-wide
records, settings and audit history across a Willow restore.

## Make and check a backup

Run from the Willow checkout. Pause local writes and stop dev and preview if
either is running.

```sh
git rev-parse HEAD
git status --short
umask 077
rer export --output exports/willow.rer
rer run backup:check exports/willow.rer
```

Record the exact commit of the adapted copy with the backup. Commit or retain a
private copy of any source changes, including application branding, so you can
recreate that build. The archive holds portable database rows, the move-in
journal with retained originals, and stored files. The check reads the full
archive, validates its integrity, and prints counts without printing records.
Export refuses to overwrite an existing backup. Use a new filename for each
backup and keep an access-restricted copy away from the machine running Willow.
If the release that made the archive predates `backup:check`, run the check
from a newer checkout using absolute paths. Use the recorded release for the
restore itself.

Sessions, provider credentials, local settings and application source stay
with the installation. Some connections and unfinished signing work are
paused or voided for recovery. The restore receipt calls out owner
reauthorization. Save original source and any required runtime configuration
separately, with credentials kept in your private configuration store.

## Rehearse a restore

Clone your adapted source into a separate folder and check out the recorded
commit. Leave that checkout's local state empty. Run `rer install` from it,
then import before running setup or dev. Replace the example archive path with
the absolute location of your private copy.

```sh
umask 077
rer install
rer import --input /absolute/private/path/willow.rer --yes
rer export --output exports/restored.rer
rer run backup:check /absolute/private/path/willow.rer exports/restored.rer
```

Compare immediately after import so sign-ins and reads that write to the audit
trail cannot affect the result. If this backup predates `backup:check`, run the
comparison from the newer checkout with absolute paths to both archives. The
two-file check compares portable records, schema, stored bytes and erasure
history independently of export time. An older archive whose restore applies
safety changes can report a difference. Review the import receipt and verify
the affected records before using the restored installation.

Return to the restored checkout and use the original owner's mailbox.

```sh
rer setup --owner-email you@example.com
rer dev
```

Open the owner's private sign-in link and confirm **Finish setup** in Willow
if prompted. Check the employer,
a current and historical record, a saved workflow, and at least one downloaded
document against the source. In a separate session check that a narrower member
still sees their assigned work and that restricted paths are denied. Active
members establish a new session with their existing work mailbox. Use
`rer dev --as member@example.com` locally and a fresh email sign-in with mail
configured when hosted. Ended access stays ended. Review connections and
credentials before reauthorizing any external work.

For recovery from an older backup, preserve later erasure history. If you have
a later archive from the same installation, use the latest one when possible.
If you need to restore the older archive, pass
`--journal /absolute/private/path/later.rer` to local import. The erasure fence
can refuse the older archive. Keep that refusal intact and recover from a
post-erasure backup.

## Reset

`rer reset --yes` removes this checkout's local data, owner and settings.
Back up and verify the archive before resetting. Reset keeps export archives.
