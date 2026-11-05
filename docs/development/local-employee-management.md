# Local employee management

Creation and deletion are native device capabilities. No employee-creation or
employee-deletion HTTP, MCP, Desktop or CLI endpoint is added. A mobile web
renderer receives its narrowly validated bridge only inside the admitted native
document; the public web app cannot manufacture the native capability.

| Surface | Create | Delete |
| --- | --- | --- |
| Aglit Host | Separate native profile and VM setup | Native managed VM and employee configuration |
| Native mobile | Separate registry identity, browser profile, files and chats | That employee's local computer, browser data, imported assets and notifications |
| Remote web, Desktop, CLI | Unavailable | No new management capability |

Windows profiles keep their independent native processes. A profile's managing
Host window exposes deletion for its selected employee; other profiles are
opened through the existing native launcher. Host account/provider logins remain
host account resources. Deleting an employee does not sign out other employees.

## Mobile storage and deletion

The native registry issues opaque refs. Names and renderer-provided IDs cannot
construct a storage binding or select a different native account. Browser stores
also record their native computer owner; deleting an arbitrary profile UUID is
rejected. Legacy stores must be opened by their original employee once to record
that ownership before deletion.

New employees receive a stable, unused wallpaper variant. Their dropdown image
is an actual native desktop frame, capped at 256 pixels and 24 KiB JPEG, refreshed
while the native host is visible. An unavailable frame leaves a wallpaper-colored
fallback. It is a saved frame, not a claim that the desktop is currently live.

The confirmation explicitly says **This cannot be undone**. Cleanup records its
native device identity in SecureStore and a retry journal in the original native
registry. It revokes the old runtime, stops tasks and sessions, removes the Linux
container, native browser stores, imported photo copies and document grants,
cancels that employee's notifications, and removes its secure records and entire
native computer directory (including sessions, assets and thumbnails). Interrupted
cleanup remains unavailable for selection and can be retried. Tombstone receipts
prevent stale refs, background saves and delayed photo imports from resurrecting
an employee. Originals in the user's Photos library or Files locations are not
removed when an employee's imported copy/grant is removed.

## Linux container engine v2

The v2 native engine runs one QEMU guest and a root broker on its private virtio
channel. Only native code supplies the account/computer scope, preview slot and
random preview secret in the closed `container-protocol.json` envelope. The
employee tool protocol remains `protocol.json`; scope, paths on the phone and
preview credentials are not tool arguments.

`containers.py` starts a separate systemd-nspawn worker for each employee. Each
worker has a private mount, PID, user and network namespace, a separate writable
root folder, and CPU, memory and process limits. The image's immutable software
template is copied lazily, using reflinks where the guest filesystem supports
them. No sibling employee folder or native app sandbox is mounted inside a worker.
Networking uses a separate slirp4netns instance with host-loopback access disabled.
The worker runs the unprivileged `mobile` agent through a private pipe.

Per-employee preview relays require a native-generated HttpOnly cookie held only
in that employee's WebKit store. They enter only the owned worker's network
namespace and forward to its port 8000. The native secret is removed before a
request reaches the employee's server. A sibling browser profile does not receive
that cookie. Deletion joins the original worker's shutdown before removing its
folder and is idempotent on retry; the shared guest and other workers survive.

### Admission and outstanding acceptance

This is a source implementation, not native or security acceptance evidence.
Do not enable the v2 flag in a release merely because syntax checks pass.

A disposable mobile Linux image must include systemd-container, slirp4netns,
nsenter, user/PID/network namespaces, cgroup memory controls and TUN support.
The optional fourth argument to `scripts/mobile/install-linux-preview.sh` installs
`containers.py` and prepares its template in that disposable image. It is not a
physical-host provisioning command. A separate admitted Dev app may opt in with
`prepare-linux-preview.py --container-engine` and the matching v2 image.
Existing signing, artifact custody and release gates still apply.

The old single-guest engine never silently shares an existing guest with a new
employee. It rejects additional Linux employees until updated. V2 also explicitly
rejects an existing v1 Linux disk instead of opening an empty replacement or
claiming its files were migrated. Those original disks remain intact. In-place
migration of existing experimental v1 Linux disks is an outstanding delivery gate;
it has not been implemented or accepted by this change. Ordinary browser/virtual
workspace employees do not require that experimental Linux migration.

Native builds and real-device acceptance remain outstanding. Acceptance must use
new temporary employees, prove cross-employee file, browser-cookie, process and
preview isolation, delete one employee with real assets and active work, verify
its native folders/stores are removed, and cold-open the surviving employee.
Verify Mac VM creation/removal and Windows profile relaunch through their actual
native Host surfaces. Preserve existing employee identities, accounts and work.
