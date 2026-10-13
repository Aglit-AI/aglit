# Native terminal, file and search execution

Aglit registry tools authorize requests and resolve agent/session/profile and canonical paths before calling the replaceable `NativeIoBackend` interface. The Codex implementation launches the shipped native executable with an isolated ephemeral `CODEX_HOME`; no model turn, account or proxy is required. No native interactive permission request is automatically approved.

TerminalService remains the compatibility and stream facade. Native `command/exec` owns host PTYs; input, resize and close use its process receipts. Existing terminal stream sequence/backlog, raw subscriber, shell command markers, previews, snapshots and audit paths receive the same output events. The facade no longer loads node-pty or falls back to tmux/raw shell processes. Streaming noninteractive execution records native stdout, stderr and exit status, including output truncation and subscriber delivery failure.

File and search callers retain path authorization, backups, conflict guards and proof projection. The backend exposes filesystem RPCs, sandboxed upstream apply-patch and the shipped Codex ripgrep binary. Tool inputs never select raw sandbox policies. Indeterminate native execution failures require recovery from backups rather than racing a possibly unfinished mutation.

## Remaining parity boundaries

Codex's installed readOnly/workspaceWrite sandbox policy allows broad reads; it does not offer an allowed-read-root field. Required managed container isolation for restricted terminal profiles therefore remains until an equivalent native read boundary is proven. Native workspaceWrite restricts writes to backend-supplied roots and networking follows backend policy; unrestricted profile wildcards are explicit existing profile grants.

Native process receipts do not expose shell PIDs. Existing conservative idle cleanup requiring a PID and proof of no shell jobs skips these native shells; explicit stream/session close terminates the owned native process. The service shuts down its owned runtime after 30 seconds with no active execution. Unix runtime shutdown terminates its owned process group. Windows lifecycle and authenticated product chat thumbnails/audit require release acceptance; a transport-only diagnostic is not that evidence.
