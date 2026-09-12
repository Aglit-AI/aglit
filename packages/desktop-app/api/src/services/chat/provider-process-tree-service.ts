import { execFile } from 'child_process';

type ProviderProcessRow = {
  pid: number;
  parentPid: number;
  processGroupId: number;
  command: string;
};

export const isProviderProcessCommand = (command: string): boolean =>
  command.includes('mcp-stdio-server') ||
  /(?:^|[\\/\s])codex(?:\.js)?\s+exec\b/i.test(command) ||
  command.includes('codex-code-mode-host') ||
  /(?:^|[\\/\s])claude(?:\s|$)/i.test(command) ||
  /(?:^|[\\/\s])gemini(?:\s|$)/i.test(command);

export const extractProviderProcessRootsForSession = (
  processOutput: string,
  sessionId: string
): ProviderProcessRow[] => {
  const rows = new Map<number, ProviderProcessRow>();
  for (const line of processOutput.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const row = {
      pid: Number.parseInt(match[1], 10),
      parentPid: Number.parseInt(match[2], 10),
      processGroupId: Number.parseInt(match[3], 10),
      command: match[4],
    };
    rows.set(row.pid, row);
  }

  const sessionArgument = /--session-id\s+([^\s]+)/i;
  const roots = new Map<number, ProviderProcessRow>();
  for (const row of rows.values()) {
    if (!isProviderProcessCommand(row.command)) continue;
    if (sessionArgument.exec(row.command)?.[1] !== sessionId) continue;
    let root = row;
    const visited = new Set<number>([row.pid]);
    while (root.parentPid > 0 && !visited.has(root.parentPid)) {
      const parent = rows.get(root.parentPid);
      if (!parent || !isProviderProcessCommand(parent.command)) break;
      visited.add(parent.pid);
      root = parent;
    }
    roots.set(root.pid, root);
  }
  return [...roots.values()];
};

export const readProviderProcessRows = (): Promise<string> =>
  new Promise(resolve => {
    if (process.platform === 'win32') {
      const script =
        'Get-CimInstance Win32_Process | ForEach-Object { "{0} {1} {0} {2}" -f $_.ProcessId,$_.ParentProcessId,$_.CommandLine }';
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', timeout: 2_000, maxBuffer: 2 * 1024 * 1024 },
        (_error, stdout) => resolve(stdout || '')
      );
      return;
    }
    execFile(
      '/bin/ps',
      ['-axo', 'pid=,ppid=,pgid=,command='],
      { encoding: 'utf8', timeout: 2_000, maxBuffer: 2 * 1024 * 1024 },
      (_error, stdout) => resolve(stdout || '')
    );
  });

export const coldStopResidentProviderProcessesForSession = async (
  sessionId: string
): Promise<number> => {
  const roots = extractProviderProcessRootsForSession(await readProviderProcessRows(), sessionId);
  let stopped = 0;
  for (const root of roots) {
    try {
      if (process.platform === 'win32') {
        await new Promise<void>(resolve => {
          execFile('taskkill.exe', ['/PID', String(root.pid), '/T'], { timeout: 2_000 }, () =>
            resolve()
          );
        });
      } else {
        process.kill(-(root.processGroupId || root.pid), 'SIGTERM');
      }
      stopped += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        console.warn(
          `[ProviderProcessTree] Failed to stop resident provider tree for session ${sessionId}:`,
          error
        );
      }
    }
  }
  return stopped;
};
