# Legacy Pipeline worktree compatibility

Canonical agent guidance lives in `skills/aglit-development-validation/`.

This directory is retained only because already-running Pipeline runners use a
frozen task-worktree profile that includes this path before checking out a newer
release. Removing it prevents those runners from preparing any new release,
including a release that updates the runners themselves.

Keep this compatibility marker until all supported Pipeline runners use the
`skills/` profile. It contains no executable code or private configuration.
