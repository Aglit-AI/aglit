# Shared Host platform adapter

Mac and Windows migrate to `packages/host-setup-shared/src/contracts/customer-host-platform-adapter.ts`.
This is the native implementation boundary, in addition to the existing shared
setup UI, renderer bridge and `CustomerNativeVmControls`. The contract and shared
continuation are available before either platform's migration is complete.

The current native entrypoints are `customer-setup-main.ts` (Mac),
`customer-windows-setup-main.ts` (Windows), and `dev/main.ts` (source development)
under `packages/host-app`. Their remaining direct setup calls still need to be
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
the shared continuation opens product UI only when the existing setup,
runtime and native-validation states all confirm readiness.

The contract tests exercise shared sequencing and refusal behavior in process.
They do not establish Mac/Windows installation, OAuth, inference, computer tools,
public release or rollout acceptance. Those require the actual native paths.
