# Windows host app boundary

The Windows host is the same dedicated eight-file host app (`@aglit-ai/host-app`) compiled for Mac. Its ASAR contains package metadata, setup/controller main and preload, the public factory/baseline parsers, and three setup renderer assets. Electron displays setup and the original enrolled VM. The only Windows-specific host resources are the two pinned unattended-install templates and public entry, fleet-exclusion and baseline descriptors. No guest executable, provider SDK, worker, portable Git or node_modules is copied into the host app.

`electron-builder.windows-controller.config.cjs` admits that exact compiler receipt and frozen source through native SID/DACL/file-identity reads, verifies the ASAR and copied public resources, and packages a per-user NSIS executable. The explicit accepted policy is unsigned Windows. Missing actual guest baseline inputs fail closed; there is no default URL, signing key or manufactured ready state. This config does not inherit the full guest packaging hooks or a paid VirtualBox Extension Pack requirement. Windows11 Home uses the existing free VirtualBox/WHP setup path.

`customer-windows-guest-baseline.schema.json` describes a separately produced immutable Windows Electron guest ZIP. The release owner supplies its actual public GitHub release URL, source/version, byte count/checksum, native compatibility fingerprint, embedded Ed25519 PUBLIC KEY/key ID, enrolled Git production feed, portable Git/Codex binary paths and hashes, and full regular-file closure. The real guest launcher is `Aglit AI.exe` with the existing bundled runtime supervisor, native Node/Codex/InputHelper, Chrome extension and native dependencies. The eight-file controller is never its guest application.

The host parses the installed descriptor before any guest effect. The original enrolled VM reserves the exact source/file manifest, acquires the archive without account credentials, bounds redirects/download/expansion, checks the actual archive and every file, and preserves differing existing software and failed partials. Bootstrap rechecks native build metadata before its existing guest-only Chrome/Codex and interactive startup work. All fixed bootstrap programs and private records use original guestcontrol stdin through a small closed PowerShell trampoline. Program and private-record bytes are not exposed as IPC/tool inputs or written to argv, environment or temporary scripts; only the fixed transport wrapper is on argv; this avoids the old bootstrap command exceeding Windows'32767-character command-line bound.

The build custody helper is build-only. Its temporary native handles protect each snapshot read and output creation; they are not the long-lived update/worker HANDLE leases. `fastGitUpdates:false` is mandatory and the existing Windows supervisor automatic Git polling remains denied. Enabling updates still requires actual protected original-profile SID, held root/manifest file handles without write/delete sharing, reparse/rename/link/write/delete qualification, fixed portable Git transport/CA closure, and full worker/Node child drain on the original Windows machine.

This checkpoint does not claim an admitted native ZIP, compiled host, actual ACL/C# behavior, vendor bootstrap, model-account reuse, interactive VM readiness or a recording. Remaining gates are the shared compiler Windows integration, real baseline/Git production and transport admission, original-builder package/resource checks, then actual Download/install/account/browser E2E on the original assigned devices. No source-only receipt qualifies release or merge.
# Official portable Git build input

The Windows baseline producer uses `scripts/deploy/customer-windows-portable-git.cjs`
with its closed JSON schema. `plan` reads only the exact reviewed source and
official MinGit archive; it cannot qualify an installation. `produce` requires the
original allens-windows machine, its exact Tailscale identity, the current native
owner and real heavy/finite build queues. The output root is a fresh task-owned
native baseline; the complete vendor layout is retained under
`dist-electron/runtime/git`.

The fixed official MinGit 2.56.0.2 archive contains 373 regular files, including
the HTTP/HTTPS helpers, public CA bundles and license. Its 39,806,486 bytes are
bound to SHA256
`da35e72aa21c005a5a0d298cfbae110bc1609a815730ea0dde84b01a1b3cd3be`.
The producer keeps `cmd/git.exe`, `ucrt64/bin`, and the vendor CA path; it does
not rename executables or manufacture a version receipt. The original-builder
qualification uses the canonical portable Git qualifier against the small public
`https://github.com/octocat/Hello-World.git` repository, with isolated configuration,
an actual shallow fetch and commit read. The fixed Node worker and all its Git
children belong to one native Windows Job. A receipt is accepted only after that
Job drains and the final native file closure is independently rechecked.

Supply one absolute JSON input containing only `mode`, `sourceCommit`, `archive`
and `nativeRoot`; no source or credentials are accepted in command arguments.
Invoke the checked-in producer through the actual canonical heavy and finite
wrappers. Every failed archive, stage, probe output and manifest remains in the
owned task namespace. This source change does not qualify native ACL/process
behavior or enable Windows fast Git updates. The original-builder operation and
subsequent full Electron guest baseline still require actual build receipts.
