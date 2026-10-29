# Shared Host platform adapter

Mac and Windows migrate to `packages/host-setup-shared/src/contracts/customer-host-platform-adapter.ts`.
This is the native implementation boundary, in addition to the existing shared
setup UI, renderer bridge and `CustomerNativeVmControls`. The contract and shared
continuation are available before either platform's migration is complete.

The current native entrypoints are `customer-setup-main.ts` (Mac) and
`customer-windows-setup-main.ts` (Windows) under `packages/host-app`.
Mac source development loads the actual Host controller inside its signed
development shell, so it uses the same Mac setup entrypoint. Their remaining direct setup calls still need to be
routed through the adapter; the contract is not proof of a completed migration.
Implement `bootstrapComputer` by calling the existing platform bootstrap, not by
reimplementing its installers: `electron/customer-guest-native-bootstrap.ts` on
Mac and `electron/customer-windows-guest-bootstrap.ts` on Windows. Both reuse
`packages/host-setup-shared/src/contracts/customer-native-public-assets.ts` for
reviewed public Codex/browser resources. Mac capture permissions reuse the scoped
customer mode in `scripts/deploy/managed-macos-tcc.py`. Keep Windows permission
and native process custody in its existing Windows implementation.

Contract version 2 requires an explicit `environment` on both the native adapter
and every computer: `development`, `canary`, or `production`. Shared continuation
rejects computers from another environment before credentials or bootstrap.
Use the profile/runtime mapping in `customer-host-environment.ts`: development
uses its own VM and local development runtime; Canary uses a separate profile/VM
and Canary guest release; production retains the original profile/VM and stable
guest release. Reuse the official base image, but never reuse an employee disk,
profile, identity, credentials or runtime across environments. Environment
selection is native configuration, not renderer-supplied authority. Existing
VMs remain in their original environment; never relabel them to test a release.
Native profile selection and local guest-development startup must implement this
contract; the contract alone does not establish that either runtime works.

For an existing stopped source-development VM, `node packages/host-app/scripts/dev.cjs
--existing-vm-cpus 2` applies the supported CPU count through its native consumer
before opening setup. The change retains enrollment and uses a recoverable
intent across configuration and record writes. This flag rejects managed mode;
installed Mac resource editing remains unavailable until its runtime provenance
can be renewed through the platform adapter.

The shared New Hire action branches by application surface. Desktop creates a
local computer through its native bridge. Web submits a cloud-device request
through the existing public hire-request email endpoint. A desktop failure must
never fall back to sending a cloud request. Email request acceptance does not
mean that a cloud computer has already been provisioned.

Use `createCustomerHostComputer` for **New employee** and
`finishCustomerHostComputerSetup` to continue setup. Missing Codex credentials
automatically enter official OAuth. The native adapter supplies the official
sign-in dependency in the user's account; do not require a manual Codex app
installation. Existing guest credentials take precedence and stay unchanged.
Bootstrap apps and dependencies through the native scripts. The UI says only
that the mini computer is getting ready, with a progress circle and Cancel.
Native OS permission prompts appear only when actually required.

After successful native validation, `selectComputer` opens the shared public API
product UI through the existing authenticated Host bridge. Keep product UI there.
The employee selector lists the native computers, selects an existing computer,
offers **Shut down**, and uses **New employee** to create a distinct computer.
Do not turn New employee into a reset of the current singleton record. Migrate
that original record in place without changing its identity, storage or running
work. Keep each subsequent computer's profile, VM, setup checkpoint and native
connection separate. Shutdown applies to the selected guest, never the physical
host, and is not deletion.

Adapters must retain their existing native owner, publisher, enrollment,
credential and process checks. A catalog ID is routing context, not authority.
Expose narrow validated IPC operations to the fixed first-party main frame;
never serialize the adapter, private paths, command runners or credentials into
the public UI. Use the existing local setup state and VM-control capabilities;
do not invent a second readiness flag. Script completion is insufficient:
the shared continuation opens the configured, running guest's product UI so its
active conversation can perform native onboarding. This does not promote the
installed checkpoint to ready: readiness still requires actual native validation.

The contract tests exercise shared sequencing and refusal behavior in process.
They do not establish Mac/Windows installation, OAuth, inference, computer tools,
public release or rollout acceptance. Those require the actual native paths.

## Selected-profile native composition

The Host controller and both local development entries now compose
`customerProfilePlatformAdapter` around their existing native operations and
use the shared continuation for Finish setup and native-validation completion.
Each process remains bound to one private catalog profile. The collection menu
allocates a separate profile for New employee and opens its own native process;
the profile adapter lists only that process's computer. It cannot retarget a
running enrollment or reset the primary computer. Initial creation retains the
versioned installer terms and uses the adapter's guarded create operation.

An existing configured application checkpoint named `installed` is presented
as `ready` to the shared continuation only while its original runtime is ready
and its existing native validation is validated. That derivation is not saved
as another readiness flag. Opening the configured product for onboarding retains
its native enrollment, private SDK lease and running-guest checks. A revoked
validation cannot open this continuation.
Windows observes its original enrolled guest's Codex login without returning
credentials, and preserves vendor-refreshed tokens when continuing setup.

Automatic sign-in dependency provisioning remains a native migration gap:
Windows currently reuses the protected existing-account import, and Mac reuses
the official verified-app login flow. The shared contract does not establish
that a missing dependency or missing login has been provisioned. Native OAuth,
guest bootstrap and full end-to-end qualification remain required.

Windows initial creation now waits for the original guest integration and native
enrollment through the same bounded runtime continuation used for recovery.
Native custody failures remain terminal. The shared page retains Cancel while
that operation is pending and distinguishes a stopped installer from a running
installation. Existing setup checkpoints remain resumable.

## Windows local application development

The unpackaged Host can consume a distinct private development archive. Build the
ordinary local Desktop from a clean task checkout, with signing and publication
disabled. Then run `pnpm --dir packages/host-app run prepare:windows-application
--app <absolute task-local Desktop .cache output>/win-unpacked`. The producer
requires the actual clean source/build identity and bounded native file closure,
then seals the archive in `.dev/profiles/development-application-v1`. Existing
caches and failed attempts are preserved.

The normal Host `pnpm run dev` entry loads that fixed cache. The same native VM
ownership, private transfer, extraction, dependency installation and bootstrap
checks still apply. Packaged Hosts reject this development option. The local
format has no public URL or publication/signing acceptance, and a prepared
archive does not prove guest enrollment, model/browser readiness or e2e success.

The shared setup shows detected AI accounts before Continue. That action saves
the selected account and name, installs dependencies, and opens the product;
there is no separate post-install Open AI step. Existing copied accounts remain
bound to their original guest, including during read-only account review.

For Windows PowerShell Direct streaming, consume the automatic `$input`
enumerator inside the remote process block; `$_` is empty for Invoke-Command
input. Unwrap output with
`$out.PSObject.BaseObject`. Windows PowerShell unwraps collection entries into
strings, so `$out.BaseObject` produces empty frames. Drain buffered output even
when EndInvoke fails, and preserve only closed error class/line/guard metadata;
never log private SDK grants or raw native exception messages. Verify the actual
Host UI handshake after changing this path.

`PSDataCollection.Count` retains consumed input and is a lifetime count, not
a pending queue depth. Do not gate additional input on a small retained count;
use bounded lifetime/byte budgets. Also flush each chunk copied into
`Process.StandardInput.BaseStream`: Windows PowerShell uses a buffered file
stream there, and an unflushed small HTTP request can remain unread until more
traffic fills the buffer. The native input pump must flush without waiting for
end-of-input. A ready SDK handshake alone does not verify either direction of
the transport; check an ordinary actual Desktop request after the handshake.

Windows Host source development builds the local Desktop product UI through
`scripts/prepare-development-console.cjs` before launching `pnpm run dev`. The
unpackaged window serves those fixed local assets at its normal console origin;
SDK sender and original guest authorization are unchanged. Compile-only skips
that UI build. Host active-session streams use the native Host HTTP stream, not
Desktop-only Electron IPC.

A changed retained development application can refresh its public software in
the same enrolled test VM. Verify the complete pinned previous reservation and
original native process owners, close the owned Host relay, preserve the old
application directory and leave the guest profile/accounts/enrollment in place.
This development path is not a packaged/public updater or employee reassignment.
