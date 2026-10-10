import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import viteWorktreeConfig from '../../../scripts/dev/vite-worktree-config.cjs';

const DEFAULT_PORTS = ['5173', '6173', '7173'];
const isWindows = process.platform === 'win32';
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const surfacesByDefaultPort = { '5173': 'web', '6173': 'app' };

const selectedPort = port => {
  const surface = surfacesByDefaultPort[port];
  return surface
    ? String(viteWorktreeConfig.resolveViteWorktreeConfig(packageRoot, surface, process.env, Number(port)).server.port)
    : port;
};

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

const main = () => {
  const ports = normalizePorts(process.argv.slice(2));
  const effectivePorts = [...new Set((ports.length > 0 ? ports : DEFAULT_PORTS).map(selectedPort))];
  for (const port of effectivePorts) {
    const pids = listListeningPids(port);
    if (pids.length > 0) {
      console.error(
        `[web-dev] Port ${port} is already in use by PID ${pids.join(', ')}. Reuse that dev server or stop its owner before restarting.`
      );
      process.exitCode = 1;
    }
  }
};

main();
