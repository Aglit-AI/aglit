# Capture and generated-output storage

Keep reusable executable helpers under the appropriate `scripts/` directory. Root
files are reserved for repository configuration, manifests and required entrypoints.
Use `bash scripts/dev/start-root.sh` or `scripts/dev/start-dev.bat` for the relocated
development launchers; both resolve this checkout instead of a fixed device path.
Historical one-off device scripts were removed during artifact cleanup and remain
in Git history. Keep reusable agent helpers under the appropriate `scripts/` directory; use current managed-device
runbooks for supported operations. Never use broad process-name kills during dev startup.

Keep screenshots, recordings, DOM snapshots and execution-result dumps in the owning
task/session workspace or external artifact storage. Do not commit copies under
`docs/remote-access/screenshots`, `.agents/proofs`, `proof` or ticket-named folders.
Preserve authored documentation and link its original session evidence. QA scripts
default to temporary artifact storage; set their output directory to the owning session
when the evidence must persist. Generated development bundles and native `.build`
caches, `.swift-cache`, coverage reports and temporary QA browser profiles are local
outputs, not source files. Do not copy them between task checkouts.
The pre-commit artifact check rejects staged captures and caches even when force-added;
functional application assets and authored Markdown remain allowed. Run
`node scripts/git/check-no-generated-artifacts.js` for the same focused staged-file check.

Historical proof artifacts removed by AGLI-2721 remain in Git history. Existing authored
documentation can link the exact historical commit when a session artifact link is
unavailable. Deleting these entries reduces new checkout size; it does not shrink old
Git object packs or erase captures already materialized in other active worktrees.

Pipeline runner snapshots are retireable build tooling, not durable task repositories. Reuse the durable repository checkout; create a task worktree only when explicitly requested. Tooling retention must preserve any snapshot with linked Git worktree administration, including stale or unknown registrations; clean files and merged commits do not release that ownership.

## Repository layout

- `packages/` contains product and shared package source.
- `scripts/` contains reusable operations, development and diagnostic helpers;
  synthetic model image inputs live in `scripts/qa/fixtures/model-images/`.
- `skills/` is the canonical agent skill catalog. `.agents/skills/` contains only
  relative discovery links maintained by `scripts/codex/sync-repo-skills.mjs`.
- `docs/chrome-extension/` contains Chrome extension publishing and verification notes.
- `docs/archive/evidence/` preserves historical authored acceptance notes; these
  records are historical context, not evidence of current product validation.

Keep new evidence, generated wrappers, temporary helpers and build locks in the owning
session or ignored local output. Do not recreate the retired top-level `agents/`,
`manual/`, `evidence/` or `.generated/` source directories. The generated Safari wrapper
was unreferenced; it remains recoverable from Git history. Runtime `.build-locks/`
remains local ignored state. ESLint tooling and the obsolete completion-artifact test
configs were removed in accordance with the repository's no-test/no-formatting policy.
