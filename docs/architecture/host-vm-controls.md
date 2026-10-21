# Host VM controls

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
