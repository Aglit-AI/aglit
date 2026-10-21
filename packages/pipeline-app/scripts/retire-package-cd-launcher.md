# Original Agle launcher retirement

This helper is prepared source. It has not been invoked on the installed launcher.
It neither certifies pipeline parity nor completes migration. Do not use `--retire`
until all package/native branch behavior, cache/build reuse, command and agent
workflows, deploy outcomes, gates, queues, history, logs, UI and self-update have
been verified with the successor on the original devices. Original active work
must first finish. Windows physical-host bridge and companion evidence remain
separate requirements; this helper cannot authorize them.

Run with the reviewed source's Node runtime:

```
node packages/pipeline-app/scripts/retire-package-cd-launcher.cjs --dry-run
```

The default is a read-only observation. It validates the original device/profile,
pinned original physical host and VM disk, private config, retained LaunchAgent,
committed entry source, actual launcher/controller PID births, dispatch owner
pointers and bounded guest/host process plus working-directory inventories. A
missing/ambiguous record, active job or unknown finite command refuses the check.
The returned binding digest is an observation, never an admission lease or parity
certificate. No disable, bootout, source update, install, config change or receipt
write occurs in this mode.

Only after the separate parity/cutover review may an authorized operator run:

```
node packages/pipeline-app/scripts/retire-package-cd-launcher.cjs --retire --expect-binding <reviewed-dry-run-binding-sha256>
```

Retirement acquires existing dispatch, every original package lane, runner,
recovery and build journal leases before any service action. It rechecks the exact
binding and idle custody while those admissions are fenced. It never attempts to
acquire the live launcher's own lease during preflight. It then persistently
`launchctl disable`s only `gui/<original uid>/ai.aglit.package-cd` and asynchronously
boots out exactly that registered label.

Once registration is positively absent, it releases only the runner lease while
retaining dispatch and every package fence. This lets the original launcher
perform its normal `controllers/active.json` cleanup. Keeping the runner lease
through cleanup would strand that file. It waits for the bound native processes,
acknowledged bootout and normal cleanup, then acquires launcher and runner leases
and rechecks the queue digest, unchanged config/plist and absence of finite work.
No direct signals, forced kill, JSON deletion, older refresh helper, new source,
bootstrap replay or automatic re-enable is used.

An explicit retirement writes a private, fsynced receipt under the original
`controllers/retirement-attempts/` directory before each service mutation. Partial
disable/bootout or uncertain closure is recorded as `retired:false`; inspect that
receipt and actual service/custody before any next action. A success receipt proves
only persistent retirement and native admission closure. It preserves the plist,
config, all queues/gates, cache/build directories and original history/logs.

If a reviewed rollback is needed, the exact inverse registration preference is:

```
launchctl enable gui/<original uid>/ai.aglit.package-cd
```

Enabling does not itself bootstrap the retained definition. Do not enable or
bootstrap blindly: first transfer custody away from any generalized/native owners
and preserve all current work. The helper never runs this rollback.

The verified successor must retain imported historical records/log packets before
legacy deletion. A later, separately verified finalization must transfer sole gate,
queue and history authority into its durable state, disable old control routes and
remove the runtime dependency on old config/journals/KV readers. Only then may old
source, config, services and migration code be removed. This helper performs none
of those deletion/finalization steps.
