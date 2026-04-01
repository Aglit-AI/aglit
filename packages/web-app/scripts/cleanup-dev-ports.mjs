import { execFileSync } from 'node:child_process';
import process from 'node:process';

const DEFAULT_PORTS = ['5173', '6173', '7173'];
const isWindows = process.platform === 'win32';

const normalizePorts = values => {
  const unique = new Set();
  for (const value of values) {
    const trimmed = String(value ?? '').trim();
    if (!/^\d+$/.test(trimmed)) {
      continue;
    }
    unique.add(trimmed);
  }
  return Array.from(unique);
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const listListeningPids = port => {
  try {
    if (isWindows) {
      const output = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' });
      return output
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
        .filter(line => line.includes(`:${port}`))
        .filter(line => /\sLISTENING\s/i.test(line))
        .map(line => {
          const parts = line.split(/\s+/);
          return parts[parts.length - 1] || '';
        })
        .filter(pid => /^\d+$/.test(pid));
    }

    const output = execFileSync('lsof', ['-tiTCP:' + port, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return output
      .split(/\r?\n/)
      .map(value => value.trim())
      .filter(pid => /^\d+$/.test(pid));
  } catch {
    return [];
  }
};

const killPid = (pid, signal) => {
  try {
    if (isWindows) {
      const args = signal === 'SIGKILL' ? ['/PID', pid, '/T', '/F'] : ['/PID', pid, '/T'];
      execFileSync('taskkill', args, { stdio: ['ignore', 'ignore', 'ignore'] });
      return true;
    }
    process.kill(Number(pid), signal);
    return true;
  } catch {
    return false;
  }
};

const clearPort = async port => {
  let pids = listListeningPids(port);
  if (pids.length === 0) {
    return;
  }

  console.log(`[web-dev] Releasing port ${port}: ${pids.join(', ')}`);
  for (const pid of pids) {
    killPid(pid, 'SIGTERM');
  }

  await sleep(400);
  pids = listListeningPids(port);
  if (pids.length === 0) {
    return;
  }

  console.log(`[web-dev] Forcing port ${port} clear: ${pids.join(', ')}`);
  for (const pid of pids) {
    killPid(pid, 'SIGKILL');
  }
};

const main = async () => {
  const ports = normalizePorts(process.argv.slice(2));
  const effectivePorts = ports.length > 0 ? ports : DEFAULT_PORTS;
  for (const port of effectivePorts) {
    await clearPort(port);
  }
};

await main();
