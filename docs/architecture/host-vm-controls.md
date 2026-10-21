# Host VM controls

## Multiple mini computers and setup licenses

The ordinary customer Host exposes a **Mini computers** native menu on Windows
and macOS. **New mini computer…** allocates a new private profile and opens its
setup in a separate native window. Existing profiles remain listed and reopen
through their own Electron single-instance owner. The original profile stays
mini computer 1; it is not migrated or reset. The collection is bounded to 32
profiles; native hardware, storage and engine limits still apply independently.
The administrative `managed-existing-vm` package retains its existing-only scope.

Each additional profile has its own installation identity, setup draft, account
consent/vault, enrolled VM, guest transport and update custody. A closed UUID
selector routes only to an existing owner-checked collection record. It cannot
create a profile, select an arbitrary VM/path, adopt an administrative employee,
or substitute another physical host. Creation is serialized across processes.
Interrupted allocations stay preserved for review rather than being overwritten.
Generation handoffs retain the selected profile.

The shared **Set up your mini computer** step links Microsoft Windows 11 and
VirtualBox terms on Windows, or Apple's macOS Tahoe agreement and the pinned
Tart license on Mac. The checkbox starts unchecked. The native sender/main-frame
boundary rejects missing, outdated, cross-platform or unknown acceptance inputs
before download or creation, and records a versioned local receipt in that mini
computer's private profile. A second mini computer requires its own acceptance.
The accepted first-party setup action covers creation and Windows installation
for that one newly generated VM, without a second pair of native dialogs. Account
copying retains its independent consent. Background development boots its own VM
headlessly; it never opens a VirtualBox frontend or changes employee enrollments.
The links open only fixed publisher documents through the native bridge; no
arbitrary URL is accepted. Installer and native account consent remain separate.

Windows normally resolves the official Microsoft installer download and verifies
the product-pinned SHA-256 before passing media to VirtualBox. Completed media is
cached in the same native owner's collection root for subsequent mini computers.
Interrupted media resumes with bounded range requests; it never replaces an
enrollment or an installed VM. Only allowlisted Microsoft HTTPS media hosts are
followed. Microsoft may require a browser download; the step then exposes the
official download page and **Use downloaded Windows**, using the same digest
check. Downloading media does not provide a Windows license. Each new Windows
mini computer needs an applicable license. The existing Mac vendor-image flow
continues to download and verify its pinned image through Tart.

```mermaid
sequenceDiagram
  participant User
  participant Host as Original native Host owner
  participant Profile as New private mini-computer profile
  participant Vendor as Microsoft or Mac vendor image
  participant VM as New local VM
  User->>Host: New mini computer
  Host->>Profile: Allocate independent owner-checked profile
  User->>Profile: Review and accept platform license terms
  Profile->>Profile: Validate closed input and save local receipt
  Profile->>Vendor: Acquire official media (or verify local download)
  Profile->>VM: Create independent native enrollment
  User->>Profile: Consent to account copy and native app setup
  Profile->>VM: Configure Desktop and connect existing product UI
```

Local development uses task-local `.dev/profiles` rather than the installed
customer or administrative employee profiles. Windows development reuses the
canonical Windows setup and guest custody through a development-only runtime
adapter; production compilation excludes that adapter. Ordinary Windows customer
setup does not require encryption: new records use DPAPI when available or an
explicit unencrypted encoding in the native private profile when it is not.
Legacy encrypted records still require successful decryption before replacement.
Native profile, media and guest-app admission failures remain blockers, not readiness.

The installed Host app owns VM lifecycle operations. Its local setup window can
create, start, stop and restart its enrolled mini computer, and configure resources
where the native adapter supports them. The UI reads native state and advertised
capabilities, refreshes after each action, and offers manual status refresh.
Starting an existing VM never reruns account copy or application bootstrap.
The current Mac native adapter advertises status and Stop only. Start and Restart
remain unavailable until its existing-guest recovery can reopen without bootstrap;
the setup journey and managed teammate recovery retain their existing paths.

Windows customer setup uses VirtualBox with Windows Hypervisor Platform. WHP is
the Windows virtualization interface; this does not select Hyper-V VMs. An
existing managed Hyper-V enrollment retains its separate legacy adapter until an
authorized same-host retirement. Lifecycle controls never switch engines,
replace an enrollment, or choose a VM by a caller-supplied name.

The Host's fixed setup IPC accepts only its original local window and main
frame. Native custody rechecks the enrolled VM, original host and OS owner before
acting. Resource changes retain their existing stopped-state and ownership
checks. Delete, suspend and arbitrary guest terminal execution are absent from
this lifecycle surface; normal guest commands continue through `p1_terminal`.
The old guest-side `p1_vm` custom script and its direct Hyper-V/Tart execution path
are retired.
The same-team `p1_employee action="restart_vm"` tool, its signed public recovery
queue and independent physical-host poller remain available. Both IC and manager
action catalogs retain that action. These recovery adapters are not removed or
engine-switched as part of retiring the old custom script.

Guest agents use `p1_system` with action `host_vm_control` and operation `status`,
`stop` or `restart`. The request travels through the enrolled guest's private
mailbox to its running Host app. Each exchange checks the original owner and
configured agent. The Host validates the closed request, enrollment binding and
expiry before using the same native lifecycle boundary. Requests expire after
30 seconds; the Host polls every three seconds and its heartbeat expires after
12 seconds. Unknown, stale or mismatched requests fail closed. The mailbox carries
no arbitrary command, host selector or VM selector. Tool execution context supplies
the request identity; callers cannot select an idempotency key.
Before acknowledging an intent, the Host seals a bounded 24-hour admission
journal in its OS-protected profile. A repeated or uncertain original execution
cannot trigger a second VM operation, including across Host or guest restarts.

```mermaid
sequenceDiagram
  participant UI as Host setup window
  participant Agent as Enrolled guest agent
  participant Host as Host app
  participant VM as Original enrolled VM
  UI->>Host: Fixed local lifecycle action
  Agent->>Host: Bound mailbox request with expiry
  Host->>Host: Validate owner, enrollment and native custody
  Host->>VM: Supported lifecycle operation
  Host->>Host: Observe resulting native state
  Host-->>UI: Current state and capabilities
```

Status can include the same chat's latest request receipt: `queued`, `accepted`,
`failed` or `expired`. An `accepted` receipt means the Host accepted the request,
not that the operation completed. Stopping or restarting the guest can disconnect the requesting agent
before a final response arrives. Inspect the Host's resulting state before any
retry; do not replay an uncertain mutation automatically. The Host app must stay
running to consume requests, so this is separate from the managed physical-host
recovery poller used when a guest is offline. No deployment or installed-device
migration is implied by these source changes.
