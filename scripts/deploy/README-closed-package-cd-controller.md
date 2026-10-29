# Closed Package CD controller reconciliation

The original Agle launcher refuses an existing `controllers/active.json`. A
launcher/coordinator can exit after every dispatched worker closes while leaving
that marker behind, causing each normal scheduled launch to stop before source
observation. The marker is authoritative until its closure is qualified.

`reconcile-closed-package-cd-controller.cjs` is a source-only recovery utility.
Use only with explicit recovery authorization when the normal Pipeline path
cannot recover. Run the reviewed, integrated source on original Agle as its
existing runtime user. The code verifies the installed private-key identity
against the original registry, source bytes against Git, configuration/selection
bindings, and the retained immutable controller source.

First invoke `--inspect /Users/admin/.aglit-ai/package-cd/config.json`. Save its
canonical JSON output as a private, exclusive request file outside Git. Inspection
takes the existing launcher, runner, six package-owner and dispatch-journal leases;
it creates or migrates no database and writes no controller records. It requires
no active dispatch pointers, terminal command records with native exit metadata,
and closed recorded launcher/latest coordinator/worker process identities. A live
selected controller, unavailable observation, busy lease, changed input or unknown
native dispatch outcome blocks reconciliation.

After inspecting that exact plan, `--apply <absolute-private-plan-file>` repeats
all observations under the same leases and requires the original hashes and a
plan less than three minutes old. It writes and syncs an intent, hard-links the
exact original marker inode into a new private reconciliation audit directory,
verifies both names, then removes only the original active name and writes a
completion receipt. The retained marker bytes and inode remain recoverable.
Partial outcomes fail closed; never delete an audit or reset a marker to force
another attempt.

This step changes no LaunchAgent, selected generation, queue, source checkout,
gate, retry request, build receipt or publication outcome. It signals no process
and starts no work. The unchanged existing schedule may subsequently resume
normal Package CD execution through its ordinary guards. Successful reconciliation
does not establish complete guest/physical-host idle custody, authorize a launcher
refresh or failed promotion, or transfer authority to generalized pipelines.
Legacy adoption still needs its separate original native-work census, retirement,
queue/gate/history certificate and encrypted device acceptance.

## Installed watcher recovery

For an interrupted installed watcher, use --inspect-watcher with the same
canonical config and apply only that freshly inspected plan. The separate closed
schema binds the original LaunchAgent bytes and current clean integrated source,
as well as the retained watcher's original source revision. The installed folder
may have advanced since its original witnessed startup; this does not establish
that the old process loaded the current bytes.

The same launcher, runner, all package-owner and journal leases, positive command
closures, original identity and closed-process checks remain mandatory. An active
legacy controller or retained native terminal proof requires its original recovery
path. Reconciliation archives the exact watcher marker inode; it does not invent
a native watcher terminal proof, alter the selected generation, start work or
change gates, accounts, identity or publication outcomes.
