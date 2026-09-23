# Task execution and resource recovery

Agent task plans end with an explicit cleanup todo. Reuse owned idle terminals and close unused resources after verification. Preserve user work, shared services, and deliverable servers. File operations create security/path context without allocating a PTY. Every minute the terminal service releases only unrestricted shells idle for 30 minutes with no pending operations, viewers, alternate screen, or child processes; process inspection failures preserve the shell.

Session configuration persists the source device and retains it across stale configuration writes. History responses identify the serving device. Global recent-chat navigation uses that source scope; proof URLs retain explicit device/workspace parameters, and media cache keys include both. Missing static assets return 404 instead of perpetually returning 202. Exact legacy assets migrate only within their verified local session owner.

Same-manager peer coordination uses signed employee task authorization. Caller identity, assigned source and destination devices, workspace, and canonical receipt remain required. Never repair wrong-device execution by disabling these checks. Continue the existing task on its assigned employee device with a bounded handoff, preserving both histories when session IDs collide.

An explicit scheduler pause survives deployment. During operator-authorized recovery, clear AGLIT_DISABLE_TASK_SCHEDULER and AGLIT_DISABLE_TASK_RESUMPTION in the managed launch configuration before promoting the repaired runtime. Do not change individual paused/cancelled tasks merely to restart scheduling.
