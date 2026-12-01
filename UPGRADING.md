# Upgrade an adapted Willow checkout

Rehearse the upgrade in a separate checkout using a copy of your data. Keep
the version you are running until the rehearsal has passed. Use the tagged
release from Willow and your own adapted source history.

## Before the merge

1. Review the upstream changelog and migration files. Keep the exact adapted
   commit and a verified private owner archive together. See [Back up and
   restore](docs/backup.md) for the commands and the separate runtime settings
   you need to retain.
2. Restore the archive in a fresh checkout at that commit. Compare the
   restored portable contents before opening the app. Then establish the
   owner and check that the installation works at the old version.
3. Commit any intended source changes in the rehearsal checkout and check
   that `git status --short` is empty. If the checkout was cloned from
   your fork, add the authoritative Willow remote once.

```sh
git remote add willow-upstream https://github.com/just-every/run-willow.git
next_tag=v0.1.2  # Replace with the upstream release you reviewed.
git fetch willow-upstream tag "$next_tag"
git merge --no-ff --no-commit "$next_tag"
```

## Resolve and verify the merge

Employer settings, announcements, department values, published templates and
named access are stored in local data. Git does not merge those records. Keep
them in the restored installation while you upgrade its source. A checked-in
branding file or a separate business recipe normally merges cleanly when
upstream did not change it. If `src/branding.json` conflicts, retain your
intended application name and colour and incorporate any upstream format
changes. Preserve upstream release metadata and pinned dependencies unless
your adaptation intentionally owns those changes.

Run `git status --short` and inspect any unmerged paths. Resolve source and
configuration first. Generated outputs follow their inputs:

- Preserve every already-applied migration's full name and bytes. For a
  conflict involving migration history, reconcile the histories before
  proceeding, and express changes as forward migrations. Test the upgrade
  from an imported copy of the database that already ran your migrations.
- If `sources.lock.json` conflicts, take either side as a temporary file.
  Once the source conflicts are resolved, stage the intended tree, then
  regenerate and stage the lock. Do not hand-merge its digests.
- If a contract clause changed, use the synchronization command in
  [AGENTS.md](AGENTS.md) before regenerating the source lock.

```sh
git status --short
# Only when the lock is conflicted:
git checkout --ours -- sources.lock.json
# Stage resolved files, then inspect what will be committed.
git add -u
git diff --cached --check
node scripts/edition-authoring/cli.mjs lock
git add sources.lock.json
node scripts/edition-authoring/cli.mjs check
git status --short
git commit
```

Stage newly added files explicitly if the resolutions introduced any. Verify
the source lock even when Git merges it without a conflict. Once the merge
is committed, stop any rehearsal dev/preview servers that are running and
upgrade the existing rehearsal state in place:

```sh
rer install
rer setup --owner-email you@example.com
rer verify
rer dev
```

Use the original owner's mailbox. Inspect a known current and dated record,
download a stored file, and check a published workflow and the business
branding. Sign in separately as a narrower member to verify the allowed
work and denial of restricted paths. Check the actual migration result and
read the release notes for feature-specific checks.

Apply the same verified merge to the real checkout, with writes paused and
a fresh private backup. If recovery is needed, keep the failed checkout for
diagnosis. Restore into a fresh checkout at the archived adapted commit,
verify it, and only then attempt the upgrade again. Checking out older
source in a database that already ran newer migrations is unsafe.

The [Juniper Legal example](examples/juniper-legal/README.md) gives a set of
business records and role checks to use in a rehearsal.
