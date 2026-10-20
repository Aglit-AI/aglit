#!/usr/bin/env node

const ownerPid = Number.parseInt(process.argv[2] || '', 10);
const processGroupId = Number.parseInt(process.argv[3] || '', 10);

if (!Number.isFinite(ownerPid) || ownerPid <= 1 || !Number.isFinite(processGroupId) || processGroupId <= 1) {
  process.exit(2);
}

const groupExists = () => {
  try {
    process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
};

const signalGroup = signal => {
  try {
    process.kill(-processGroupId, signal);
  } catch (error) {
    if (error?.code !== 'ESRCH') {
      process.stderr.write(`[process-owner-watchdog] Failed to send ${signal}: ${error.message}\n`);
    }
  }
};

const poll = setInterval(() => {
  // PPID is an ownership token that cannot be confused by PID reuse. A detached workload is
  // allowed to exist only while the wrapper that created it remains this watchdog's parent.
  if (process.ppid === ownerPid) {
    if (!groupExists()) {
      clearInterval(poll);
      process.exit(0);
    }
    return;
  }

  clearInterval(poll);
  if (!groupExists()) {
    process.exit(0);
  }
  signalGroup('SIGCONT');
  signalGroup('SIGTERM');
  // Keep escalation alive after polling stops, including when the child ignores SIGTERM.
  setTimeout(() => {
    if (groupExists()) {
      signalGroup('SIGKILL');
    }
    process.exit(0);
  }, 5_000);
}, 250);
