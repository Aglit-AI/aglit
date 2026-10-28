# Native Mac source development

On Apple silicon, root `pnpm dev`, `pnpm dev:desktop-only`, Host `pnpm dev`,
and Desktop `pnpm dev` use the existing MAS source adapter. They never invoke the legacy
fresh Tart setup, install a hypervisor, create a VM, or sign an app.

The original signed sandboxed Host must already own a running, enrolled VM in
`~/Library/Containers/ai.aglit.desktop.store/Data/Library/Application Support/Aglit Customer Host`,
or its `Development Profiles/<developmentProfileId>` child.
Provider sign-in, model selection, enrollment and account-copy receipts must be
complete. The request must identify that exact profile, engine, VM configuration,
physical host and guest identity. IDs do not grant admission; the adapter checks
the records, signed engine, held disk and existing guest SSH custody again.

During first setup, signing in and saving the provider/model choices authorizes
their session handoff to the enrolled VM. Host proceeds automatically without a
second account-connection confirmation. Existing owner, enrollment and durable
handoff checks still apply; reconnect never overwrites a guest-owned session.

Before the first Desktop archive download, Host verifies the original enrolled
guest over its pinned SSH connection and installs the existing guest keep-awake
agent. Downloads must not leave the guest idle until app installation starts:
a locked guest cannot complete the native Settings prerequisite. This keeps the
guest awake without changing its password or screen-lock policy.

Keep a canonical, owned 0600 request outside the checkout, matching
`packages/host-app/dev/existing-mac-store-source.schema.json`. For the original
base profile, set `"profile": "base"` and omit `developmentProfileId`. For an
isolated development profile, supply its `developmentProfileId`; optional
`"profile": "development"` makes that choice explicit. The schema rejects mixed
selectors. Both paths retain the same signed development engine, original
owner/host binding, VM, SSH, account and completed-configuration admission.
Do not copy or migrate records between them.

From the original physical Mac and an isolated checkout with its existing Host
Electron/esbuild tooling and the source dependency closure prepared:

```sh
pnpm dev --request /absolute/private/native-source-request.json --mode inspect
pnpm dev --request /absolute/private/native-source-request.json
```

The default mode is `run-host`. `run` starts only the bounded guest source lease;
`inspect` checks admission without starting a source runtime. The optional
`AGLIT_MAC_STORE_SOURCE_REQUEST` supplies the request path for plain `pnpm dev`.
Unknown options are rejected before compilation or guest operations.

Compile only the two adapter/preload entrypoints, without starting a VM or source
runtime:

```sh
pnpm dev --compile-only
```

This reuses prepared checkout dependencies; it does not install them or rebuild
and re-sign the native Host. Guest source compilation uses the existing content
cache in `host-source-build.cjs`. Changes to native Host/engine code still
require the normal signed build; a source viewer cannot replace native custody.

Select dependency installs by directory with `--filter '{./packages/desktop-app}...'`
from the repository root. The root and Desktop package share the name
`@aglit-ai/desktop-app`; selecting that name also admits the root's mobile/build
dependencies. Confirm the selected project paths before downloading. Measure the
guest's actual Data APFS free space independently of physical-host free space or
the disk image's file size. A failed source install can retain both pnpm's content
store and registry metadata caches under the adapter's private runtime directory;
use the owning native cache commands after its installer has stopped.

`run-host` is an unpackaged source viewer using the existing controller/SDK and
authenticated guest connection. The signed MAS Host remains the sole VM
lifecycle owner. After admission, the adapter may stop the enrolled guest's public
runtime to lease its ports; closing the source viewer ends that lease. Do not use
it during another owner's active guest work.

For first setup, use the genuinely signed sandboxed development Host and its
original native VM. The supported signed packaging/resource procedure is
[local sandboxed Mac guest development](../../packages/host-app/dev/README-packaged-mac-store-guest.md).
It uses the existing Keychain identities, provisioning profile and normal native
signing. This launcher supplies no unsigned first-setup adapter. Complete setup
in the VM's original profile before requesting a source lease. Existing
base-profile VMs remain in place and can use the explicit base selector after
the same full admission; sign-in alone does not establish readiness. An optional
isolated Development Profile creates its own fresh enrollment and VM through
Host setup. Neither path migrates an existing profile or VM.

Explicit web-only development (`pnpm dev:web`) retains the existing web stack.
Explicit mobile/combined stacks retain Metro and the existing service launcher;
set `AGLIT_MAC_STORE_SOURCE_REQUEST` when that stack also launches Desktop.
Their Mac VM preflight is disabled and Desktop uses the same native adapter.
Native `--request`, `--mode` and `--compile-only` flags use `dev:host` rather than
the combined service launcher; they are rejected there instead of being ignored.
Windows startup keeps its current native path. Legacy Tart enrollment, custody,
managed-device recovery, iPhone host bridge and installed-guest maintenance code
remain compatibility dependencies. This change does not uninstall Tart, delete
disks, or migrate managed devices. The obsolete fresh Mac source composition (`dev/main.ts`, `computer-context.ts`,
its Tart guest runtime and bootstrap-source adapter) has been removed. Mac startup
has no fallback to that composition. Shared employee recovery contracts retain
their existing callers and ownership boundaries.

Compilation and successful admission do not prove audio. Verify a guest tone
produces viewer decoded audio with a timed RMS rise and silence recovery, and
microphone mute/unmute changes a guest recording through the exact recognized
non-default BlackHole output and paired input.
