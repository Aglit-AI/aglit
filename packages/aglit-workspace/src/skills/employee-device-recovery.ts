/** Code-owned workspace skill; inherited by all employees, with procedures loaded on demand. */
export const EMPLOYEE_DEVICE_RECOVERY_SKILL = {
  id: 'employee_device_recovery',
  name: 'Debug and recover employee devices',
  description:
    'Recover employee runtime failures, exhausted processes, CPU pressure, terminal or Chrome leaks, and managed Mac startup failures while preserving active work.',
  kind: 'general',
  tags: [
    'employee',
    'manager',
    'device',
    'runtime',
    'CPU',
    'terminal',
    'Chrome',
    'Tart',
    'recovery',
  ],
  content: [
    'Own the recovery and the unfinished deliverable. Read the matching procedure below, inspect the assigned device through authenticated access, make the smallest justified repair within the user’s authorization, and verify actual work resumes. Continue healthy assignments meanwhile; reclaim or reassign bounded unfinished work if recovery stalls. Preserve the original task, evidence, and explicit pauses. Do not ask the user to perform routine diagnostics or foreground an app that supported tools can inspect.',
    'A green HTTP endpoint proves a server answered, not that tools or providers work. A running badge proves neither progress nor completion. Record the exact failing operation, device, generation, task/session, time, and error code. After repair, repeat that operation and check a new meaningful artifact or task milestone. Report unresolved causes honestly; a restart is recovery, not proof of prevention.',
    'If a localhost tool transport reports a response deadline or ECONNRESET, distinguish an unknown delivery outcome from a recorded still-running execution. Inspect the exact returned toolExecutionId through view_tool_result; if no record exists, diagnose admission/routing instead of repeatedly waiting on the closed request. Never resend a task mutation solely because its HTTP response was lost. A capacity read or green alias alone does not establish that this request reached the owning API. Preserve explicit pauses and continue independent healthy work while recovering the original operation.',
    'For source validation on a local dev runtime, use the checkout runbook and typed localhost SDK with configPath set to that owning runtime’s actual published ipc/sdk-ipc.json. An environment base URL does not override the endpoint in a published config. Verify the nonsecret endpoint, generation and intended dev userData before any mutation. Do not fabricate an IPC config, copy production credentials, or silently fall back to the packaged API when dev is unavailable.',
    'Use resource-pressure for high CPU, growing process counts, or fork/EAGAIN failures. Use managed-mac-startup for an unresponsive Tart guest or a generation that cannot start. Use tool-packaging when a custom tool reports a missing module. Read only the relevant procedure. Do not reset credentials, weaken tool validation, change signing/TCC identity, kill unrelated work, or invent a new transport to bypass a broken contract.',
  ].join('\n\n'),
  actions: [
    {
      id: 'balance-work',
      name: 'Balance work before dispatch',
      description:
        'Allocate work using fresh device load and verified task ownership; pause conflicts before transferring work.',
      tags: ['manager', 'capacity', 'priority', 'conflict', 'pause'],
      content: [
        'Before assigning a costly build, test, browser batch or implementation, read computer_load for candidate employees. Use fresh CPU/core, memory, socket and active-provider measurements plus the current task/run inventory. An available snapshot means the read succeeded, not that the laptop is idle or healthy. Null provider slots mean no configured ceiling; missing measurements and truncated inventories remain unknown. Use resource_pressure.pressured and its measured thresholds to recognize saturation. Do not keep adding work to a pressured or unresponsive device.',
        'Separate independent work from actual conflicts: the same files or shared checkout, browser profile/portal session, development listeners, deployment target, or equivalent build/test can need one owner even on a lightly loaded laptop. Inspect the named active tasks and exact runs; do not infer conflicts from task titles alone or stop every task on the device. Pick the highest-priority critical-path owner and send disjoint work to another healthy employee. If lower-priority conflicting work must wait, preserve its task, artifacts and continuation context, pause that exact run through the registered employee action within existing authority, and verify provider activity stopped before reassignment. Respect explicit user pauses and coordinate across managers rather than silently overriding their priorities.',
        'Schedule the existing task around observed workload and dependencies using update for priority or status, pause_until for a verifiable dependency, and resume for the same task; read their schema when needed and never invent a future start field or duplicate task. If its predecessor is unfinished at the planned start, inspect recent real activity, artifacts and the concrete blocker, then defer that same task instead of starting conflicting work. Use pause_until only for a task/action dependency resolvable on the target device or its already-declared exclusive resource. For cross-device dependencies or unverified readiness, use update with status paused and resume after the manager verifies recovery; do not invent condition types or assume a free lease means a healthy service. Rebalance when higher-priority user work arrives. Use measurable checkpoints rather than repeatedly accepting an unchanged estimate. When further effort has no viable authorized path or priorities justify stopping, preserve findings and partial artifacts, use p1_employee update with status paused to prevent future scheduled starts, then p1_employee cancel with employee_id, taskId and a clear reason to stop its current run. Cancellation is a request, not confirmed termination: read get_run and verify the provider stopped before transferring ownership. Preserve partial results and report what remains unsolved; do not mark it completed. Routine scheduling must not resume an explicit user pause or launch work through another owner’s resources.',
        'When the user stops your own task, acknowledge the request and persist that exact task as paused through p1_task update. Leave unresolved todos open and preserve partial artifacts; a final reply saying stopped does not pause durable scheduling. Verify the current run/provider stopped. Do not continue it from employee updates, incomplete-proof reminders, or automatic checkpoints until the user explicitly resumes it.',
        'A pause label alone does not release Chrome tabs, PTYs, dev servers or build workers. Have the existing owner stop only its conflicting temporary resources using their normal close/stop actions, then verify the resource is free and the new owner makes actual progress. Do not kill unrelated processes, raise resource limits, duplicate assignments or repeatedly restart tasks. Resume the same paused task when its blocker clears. Report what is running, what is waiting and why; keep the user inbox responsive while long work continues.',
      ].join('\n\n'),
    },
    {
      id: 'resource-pressure',
      name: 'Recover resource pressure',
      description:
        'Identify and release task-owned CPU, process, Chrome, capture, and terminal resources.',
      tags: ['CPU', 'EAGAIN', 'fork', 'processes', 'Chrome', 'PTY'],
      content: [
        'Read a fresh signed capacity snapshot for the exact employee. Missing or stale metrics mean unknown, not idle. Check task/provider ownership separately: an idle task queue does not prove Chrome, shells, helpers, or dev servers are idle. If execution works, collect one bounded process snapshot with PID, parent PID, CPU, elapsed time, and command. On macOS also inspect kern.maxproc and kern.maxprocperuid. When every spawn fails with EAGAIN/resource temporarily unavailable, HTTP and streaming may still work; do not start more diagnostic processes or repeatedly retry spawning.',
        'First close idle task-owned browser tabs through the browser tool, exact terminal windows through the terminal close action, and owned captures/dev servers through their normal stop path. A terminal close must release its PTY and shell, not just hide a UI card. Preserve active commands and their artifacts. If a specific owned process remains, recheck its PID, start time, and command before TERM; wait for exit and use KILL only if that exact process will not exit. Never use broad pkill Chrome, node, shells, or the whole Aglit app on a shared device. Restart Chrome only when the whole profile is verified idle and its owned tabs/state are saved.',
        'Repeat a short command and disposable file write/read after cleanup. Recheck pressure once after a reasonable recovery interval; avoid polling loops. If the OS cannot start a process and normal cleanup cannot run, use the guarded managed VM recovery procedure. Do not “fix” a leak by raising process limits indefinitely. Capture the available evidence and repair the owning lifecycle in code; load or process growth after recovery is evidence that prevention is still incomplete.',
      ].join('\n\n'),
    },
    {
      id: 'managed-mac-startup',
      name: 'Recover managed Mac startup',
      description:
        'Diagnose guest fork failures, listener collisions, and keychain prompts; restart only the identified idle VM.',
      tags: ['Tart', 'macOS', 'startup', 'keychain', 'ports'],
      content: [
        'Resolve the authenticated device to its registered host, guest, and existing VM. The host may run several employees; never infer VM ownership from a familiar name. Read Tart inventory and compare the guest’s canonical device identity. Inspect the exact generation’s bounded startup logs and health. An API port answering Chrome DevTools JSON is a listener collision, not a healthy API. Debug, API, remote, webhook, and bridge listeners must have distinct owners. Fix the source port allocator; do not keep retrying random generations or hardcode a magic replacement port.',
        'For a responsive host, test the existing guest with tart exec <vm> /usr/bin/true. A fork failure plus SSH exec failure confirms command execution is unavailable, even when the alias is green. Before a VM restart, obtain fresh active/queued task and provider counts and identify captures/user sessions. Unknown ownership is not idle. Save partial work and notify affected owners through the existing authorized task; if active work cannot be safely paused, reclaim the deliverable elsewhere while preserving that VM. Do not manufacture a completed or cancelled run.',
        'When recovery is authorized and the exact guest is verified idle, request a graceful tart stop <vm> --timeout 30. Use its existing managed launcher and saved configuration to start that same VM. Verify the other guests stayed running. Never restore/reimage/resize disks, clone identities, stop the host, or reset browser profiles as routine recovery. Verify guest commands, expected device identity, main/remote API identity, native browser input/capture, and the canonical terminal/file operation before saying the device recovered. Preserve task pauses and resume only authorized unfinished work.',
        'If Chrome or Aglit requests the dedicated aglit-signing keychain, inspect the user keychain search list. Build-signing keys should not be in the application login search list; signing uses the dedicated keychain explicitly. Apply the maintained managed keychain helper, preserving the existing login keychain and all credentials. Do not reset a keychain, invent a password, put secrets in argv/logs, or change TCC/signing identity to dismiss a prompt. OS repair and app deployment are separate operations.',
      ].join('\n\n'),
    },
    {
      id: 'tool-packaging',
      name: 'Diagnose missing tool dependencies',
      description:
        'Fix missing runtime modules through declared dependencies and isolated packaged execution.',
      tags: ['module', 'packaging', 'tools', 'deploy'],
      content: [
        'Read the live custom-tool schema and reproduce its smallest failing action without delivering duplicate artifacts. Compare the active generation’s build/tool revision, not checkout HEAD or files merely staged on disk. A missing module is a packaging failure; UI fallback may keep a task moving but does not repair the tool.',
        'Declare npm runtime dependencies in the tool’s runtime-dependencies.json and use the normal generated-tool build. Preserve ESM import exports and CJS require exports separately. Include the actual shipped SDK in an isolated smoke test outside the repository, with no parent node_modules or NODE_PATH. Test the relevant workbook/conversion/API action there. The generation build must fail before upload or activation if imports are undeclared or packaged execution fails. Do not copy node_modules or edit generated files on production devices. Validate locally, then use the authorized managed deployment path and repeat the live action.',
      ].join('\n\n'),
    },
  ],
} as const;
