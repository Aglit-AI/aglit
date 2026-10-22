# Original Windows Pipeline program compression

For explicit capacity recovery on the original Windows physical host, run:

```text
node <original-source>/scripts/deploy/with-heavy-deploy-lease.js \
  --label pipeline-cleanup-program-compression --wait-ms 15000 --disk-mode maintenance -- \
  node compress-pipeline-windows-program.cjs \
  <original-packagecd-config> <exact-build-uuid> <outside-git-evidence-directory> \
  [--include-selected] --dry-run
```

Inspect the preview, then repeat with `--apply`. Ship the adjacent PowerShell
helper and unchanged `inspect-managed-windows-deployment.ps1` with the entrypoint.
The existing original runner and recovery SQLite leases, global maintenance lease
and artifact collector lock must all be available; an occupied lock preserves work.

This manual mode accepts only the reviewed original physical SID/hardware/source
cohort and a completed Desktop producer operation with its original built receipt.
It changes only `win-unpacked/resources/app.asar` storage representation, holding
one exclusive native file handle through classic NTFS compression and full hash,
file ID, length, creation/modification time and single-link verification. Native
mapping/reference inspection must pass. Public installer assets, provider data,
unfinished builds and publication staging remain untouched.

`--include-selected` permits lossless compression of the selected raw archive and
records its exact selector hash before and after. It grants no deletion, publication
or execution permission. Preserve incomplete intents for reconciliation; do not
replay them. Measure actual free bytes and native compressed allocation afterward.
