# Repository Pipeline polling

Pipeline definitions come from committed `.aglit/pipelines.yaml` files in the
registered repository. The shared device Pipeline service fetches the configured
branch and discovers, compiles and records every package definition from that
immutable commit. No per-package source-directory list is required.

To run repository Pipelines from an existing checkout:

```sh
node packages/pipeline-app/scripts/poll-repository-pipelines.cjs \
  --repository /absolute/path/to/monorepo --branch master --once
```

Omit `--once` to keep polling and advancing package runs. The service checks Git every 30 seconds, using
the existing account's Git credential helper, SSH agent and known-host policy.
Fetch updates origin refs without switching branches or changing working files.
A repository under an admission hold is not fetched. Releasing the hold fetches it at
once, and no run is admitted until that fetch succeeds.
The command uses the device Pipeline catalog under `~/.aglit-ai/pipelines/device`;
its exclusive owner lease refuses a second controller for that catalog.

The command uses the shared service to admit affected package builds and advance
their authored command graph through existing gates. It preserves operator holds
and unresolved command ownership. Only the temporary discovery restriction from
the initial local setup is removed automatically. Local execution configuration,
when present, uses the same private Node/environment binding as the device runtime.
Employee-selected and other-platform nodes still require their registered runtime;
the local runner never substitutes another machine. A discovered definition does
not prove a successful build or deployment.

The committed definitions own the active catalog. Changes to the definition
itself trigger an update even when `watch` only selects package content. Removing a definition retires
its queued steps, prevents new steps and retries, and hides the pipeline after
all admitted work has confirmed closure. Existing executions are observed rather
than cancelled or replayed; run history, logs and artifacts remain readable.
Missing history or unresolved source custody stays visible for recovery. A file
that is still present but invalid remains a configuration error, not a removal.
Restoring a valid definition at the same path restores discovery automatically;
there is no manual delete operation or permanent discovery tombstone.

On October 31, the real monorepo fetch discovered CLI, Desktop, Host, Mobile,
Model proxy, Public API, SDK, Store screenshots and Web with zero configuration
errors. The local `ai.aglit.pipeline.repository-poll` LaunchAgent runs this
polling/execution command as the existing user.

The `cd:once`, `cd:watch`, `cd:plan`, `cd:status` and `cd:install` legacy commands,
their Mac/Windows installers, and the old controller/reservation launcher were
removed. The old Desktop-only LaunchAgent was removed as well. Shared native
build/history helpers and unresolved execution records remain preserved.
