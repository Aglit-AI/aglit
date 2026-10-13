# Failed pipeline build retention

A failed dependency installation leaves its candidate source worktree and dependency
install indefinitely: the runner clears heartbeat state but retains candidate source
for later promotion. The general 48-hour merged-worktree cleaner deliberately excludes
pipeline candidates because sealed releases still need their source. Do not widen it.

For an explicitly authorized **terminal failed build**, use
`scripts/deploy/pipeline-failed-candidate-retention.py`. This manual collector accepts
one exact build owner and defaults to a dry run. It does not select jobs or authorize
its own cleanup. An operator must inspect the authenticated pipeline job, confirm the
terminal FAILED state and requested source, retain its original evidence, and supply
that observation in a regular JSON file outside the candidate:

```json
{
  "jobId": "<exact build UUID>",
  "action": "build",
  "status": "failed",
  "sha": "<exact 40-character requested source SHA>",
  "observedAt": 0,
  "evidence": "<original authenticated job page or captured evidence reference>",
  "authority": "authenticated-pipeline-ui"
}
```

Use the real observation time as Unix seconds; it expires after 15 minutes. This is
operator-supplied evidence, not a cryptographic authentication claim or permission
grant. Do not manufacture job state from a directory name, old log or guessed owner.
Refresh the original authenticated observation before another attempt if it expires.

```sh
python3 scripts/deploy/pipeline-failed-candidate-retention.py \
  --repo /absolute/owning/repository \
  --state-directory /absolute/configured/pipeline/state \
  --owner-observation /absolute/operator-observation.json
```

Review the exact dry-run disposition, then repeat with `--apply` within the existing
explicit cleanup authorization. Run serially, one candidate per invocation. The
collector additionally serializes itself with an advisory lock. It never stops a job.

The first supported scope is intentionally dependency-only: the candidate directory
must contain only its registered `source` worktree, with no payload, receipt, archive,
admission or unknown sibling. It requires the exact candidate recovery branch and
HEAD, fresh fetch and source ancestry in `origin/master`, clean tracked/staged/untracked
state, and no worktree lock. Ignored content is limited to root/package
`node_modules` and the exact known Spotlight marker bytes written by deploy.js.
Unknown ignored content and any candidate payload defer collection.

Complete bounded native ps/lsof inventories protect cwd, mapped/open files, source
paths and build/dependency/deploy job labels. Missing, partial, stale or failed
inventories defer removal. The owner observation, registration, source, protection
state and native references are rechecked immediately before non-force
`git worktree remove`. There is no force flag, recursive fallback or age waiver.
Native checks currently support macOS only.

The candidate directory and exact Git branch remain as recovery points; neither
remote refs nor successful/admitted/promotable releases are removed. A timestamped
ledger in `<state>/failed-candidate-retention` records owner evidence, disposition and
actual before/after free bytes. Dependency allocation estimates are not promised
netfree gains because APFS sharing and concurrent writers can change the result.

Automatic retention needs a server-authenticated terminal-owner/release-pin contract
and runner lease coordination. This operator collector does not introduce a cron,
runner hook, relaxed release policy or automatic failed-job inference.
