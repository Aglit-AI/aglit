# Shared Host platform adapter

Mac and Windows migrate to `packages/host-setup-shared/src/contracts/customer-host-platform-adapter.ts`.
This is the native implementation boundary, in addition to the existing shared
setup UI, renderer bridge and `CustomerNativeVmControls`. The contract and shared
continuation are available before either platform's migration is complete.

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
