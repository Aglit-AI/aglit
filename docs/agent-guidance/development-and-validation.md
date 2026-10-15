# Aglit guidance

This guide now lives in the [aglit-development-validation skill](../../codex-skills/aglit-development-validation/SKILL.md). Its [maintained reference](../../codex-skills/aglit-development-validation/references/guidance.md) preserves the detailed guidance.

### Explicit lean desktop preset

Use `pnpm run dev:lean` (or `node scripts/dev/dev.js --preset=lean`) when the
physical host also runs employee work. It keeps the desktop runtime API, renderer
and Electron, and explicitly disables public API/proxy, hosted web, Metro,
simulators, optional workspace/interface/public-chat watchers and native helper
builds and automatic VM/process cleanup, even when the shell inherited opt-ins. Windows also omits the optional
hosted web and public API services. This preserves desktop authentication and
does not change packaged managed runtime or browser ownership. Missing Electron
artifacts fail with an explicit bootstrap instruction instead of an implicit rebuild.
The tmux desktop child uses desktop `dev:lean` so its package script cannot
re-enable a duplicate public API stack. Hosted remote
web/mobile flows need the corresponding explicit full preset; lean is not proof
that those routes work.

On macOS/Linux, lean startup reuses the existing tmux owner. Without that owner,
occupied desktop ports cause a refusal, never automatic process or port cleanup.
Ask the original owner to release a stale stack through its supported lifecycle;
do not launch a second stack or stop unrelated services. Inspect the selection
without starting anything with
`node scripts/dev/dev.js --preset=lean --print-command-selection`.

## Pipeline compilation caches

Pipeline build and public-worker jobs keep the local Nx artifact cache under
`<pipeline artifact root>/cache/nx/<platform>-<arch>`, outside disposable job/source
checkouts. Committed-source deployments select a persistent cache below their
committed-source root when the caller has not supplied `NX_CACHE_DIRECTORY`.
Sparse task checkouts include `nx.json`; keep `scripts/build` available when using
Nx targets because the toolchain fingerprint is a shared input.

Web landing/app builds and public API compilation use explicit Nx targets. Public
API workspace generation and remote UI preparation still run before compilation.
Remote UI builds use a separate `desktop-app:build-remote-ui` target and
`dist-remote-access` output, then copy the result into the existing private staging
area. They cannot restore over a live desktop development bundle. Desktop named
inputs exclude dependency build outputs and caches to avoid invalidating themselves
when outputs are restored. Source, generated contracts, configuration, lockfile,
Node version, OS/architecture and relevant build environment values remain inputs.
Environment-file contents contribute only a digest; values are never logged.

Caching covers compilation only. Source freshness, release authorization, security
scans, signing and publication still execute through their existing boundaries.
Landing-page SEO generation runs after cache restoration so date-dependent metadata
stays current. The first build for new inputs remains cold; later jobs can restore
matching outputs. Local caches remain runner-owned and are not shared with untrusted
runners. To diagnose a cache issue, bypass Nx with `NX_SKIP_NX_CACHE=true` for the
specific authorized job rather than deleting all dependency/build state.

### Recovering blocked API and Pages pipelines

Public API and Pages use the same signed `resource-release` runner boundary.
Web cards become connected only after the native runner advertises their adapter;
production deployment policy remains a separate operator-controlled switch.
An uncertain Public API/Pages attempt exposes **Reconcile stopped web release**.
That read-only job checks the exact source, job, legacy and candidate paths plus
runner process/cwd ownership. An idle runner with no retained preparation can
release the old attempt as failed. Public API also admits a retained source-only
checkout: exact frozen Git revision, clean deploy inputs, no built Worker or Pages
output, no receipt/candidate, and a frozen deploy script that requires compilation
before publication. The checkout remains intact for audit. Missing/unknown
observations or other retained files keep it quarantined. Its prior publication remains explicitly unverified; recovery
never fabricates a success receipt or modifies traffic. A subsequent release is a
new operator request through Pipeline.

Flow: operator recovery request → existing job/revision/lease checks → signed
native read-only inspection → fresh bound evidence → failed attempt with original
audit history retained → new exact-source Pipeline release. Pages runs frozen
workspace installation/generation, cached web compilation and credential scanning
before reauthorizing and publishing the selected project.

When adopting resource recovery changes, refresh the independent
`pipeline-resource-inspector.cjs` listener as well as build/inventory listeners.
Its supported resource IDs must match the server claim filter before new jobs run;
otherwise an older inspector can claim a new resource and leave it waiting for
lease expiry. Preserve the failed/uncertain attempt while that lease drains.
