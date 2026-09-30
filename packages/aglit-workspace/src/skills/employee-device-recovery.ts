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
    'Use resource-pressure for high CPU, growing process counts, or fork/EAGAIN failures. Use managed-mac-startup for an unresponsive Tart guest or a generation that cannot start. Use tool-packaging when a custom tool reports a missing module. Read only the relevant procedure. Do not reset credentials, weaken tool validation, change signing/TCC identity, kill unrelated work, or invent a new transport to bypass a broken contract.',
  ].join('\n\n'),
  actions: [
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
