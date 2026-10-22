#!/usr/bin/env node

const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const {
  probeListener,
  healthPathForSharedService,
} = require('../../../scripts/dev/listener-health');

const repoRoot = path.resolve(__dirname, '../../..');

function parseArgs(argv) {
  const parsed = {
    label: 'dev-service',
    port: null,
    host: '127.0.0.1',
    command: '',
  };

  let separatorIndex = argv.indexOf('--');
  if (separatorIndex === -1) {
    separatorIndex = argv.length;
  }

  for (let index = 0; index < separatorIndex; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];
    if (token === '--label' && next) {
      parsed.label = next;
      index += 1;
      continue;
    }
    if (token === '--port' && next) {
      parsed.port = Number.parseInt(next, 10);
      index += 1;
      continue;
    }
    if (token === '--host' && next) {
      parsed.host = next;
      index += 1;
    }
  }

  parsed.command = argv
    .slice(separatorIndex + 1)
    .join(' ')
    .trim();
  return parsed;
}

function isConflictOutput(output) {
  return /EADDRINUSE|EPERM: operation not permitted|port\s+\d+\s+is already in use|listen EPERM/i.test(
    output
  );
}

function canConnect(host, port, timeoutMs = 1200) {
  return new Promise(resolve => {
    if (!Number.isFinite(port) || port <= 0) {
      resolve(false);
      return;
    }

    const socket = net.connect({ host, port });
    let settled = false;

    const finish = value => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(value);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function isServiceReachable(host, port) {
  const hosts = new Set([host || '127.0.0.1']);
  if (host === 'localhost') {
    hosts.add('127.0.0.1');
    hosts.add('::1');
  }
  for (const candidate of hosts) {
    // eslint-disable-next-line no-await-in-loop
    if (await canConnect(candidate, port)) {
      return true;
    }
  }
  return false;
}

async function main() {
  const { label, port, host, command } = parseArgs(process.argv.slice(2));
  if (!command) {
    console.error(`[${label}] Missing command after --`);
    process.exit(1);
  }

  if (await isServiceReachable(host, port)) {
    const healthPath = healthPathForSharedService({ label, port });
    if (healthPath) {
      const probe = await probeListener({
        host: host === 'localhost' ? '127.0.0.1' : host,
        port,
        path: healthPath,
        timeoutMs: Number.parseInt(process.env.AGLIT_DEV_LISTENER_PROBE_MS || '2500', 10),
      });
      if (probe.state === 'wedged') {
        console.error(
          `[${label}] ${host}:${port} is accepting connections without answering ${healthPath}. ` +
            'Not attaching to that shared service. The public API owner recycles it; retry after it answers.'
        );
        process.exit(1);
      }
    }
    console.log(`[${label}] Reusing existing listener on ${host}:${port}`);
    process.exit(0);
  }

  const shouldUseLowResource = process.env.AGLIT_DEV_SERVICE_LOW_RESOURCE !== '0';
  const lowResourceRunner = path.join(repoRoot, 'scripts', 'dev', 'low-resource-run.js');
  const childCommand = shouldUseLowResource
    ? `"${process.execPath}" "${lowResourceRunner}" -- ${command}`
    : command;

  const maxRestartAttempts = Math.max(
    0,
    Number.parseInt(process.env.AGLIT_DEV_SERVICE_RESTART_TRIES || '5', 10) || 0
  );
  let restartAttempt = 0;
  let activeChild = null;
  let stopping = false;

  const stopChild = signal => {
    stopping = true;
    if (activeChild && activeChild.exitCode === null) {
      activeChild.kill(signal);
    }
  };
  process.once('SIGINT', () => stopChild('SIGINT'));
  process.once('SIGTERM', () => stopChild('SIGTERM'));

  const launch = () => {
    let recentOutput = '';
    const appendRecent = chunk => {
      recentOutput = `${recentOutput}${chunk}`;
      if (recentOutput.length > 8000) {
        recentOutput = recentOutput.slice(-8000);
      }
    };

    const child = spawn(childCommand, {
      stdio: ['inherit', 'pipe', 'pipe'],
      shell: true,
      env: process.env,
      windowsHide: true,
    });
    activeChild = child;

    child.stdout.on('data', data => {
      const text = data.toString();
      appendRecent(text);
      process.stdout.write(text);
    });

    child.stderr.on('data', data => {
      const text = data.toString();
      appendRecent(text);
      process.stderr.write(text);
    });

    child.on('exit', async code => {
      activeChild = null;
      if (stopping) {
        process.exit(code ?? 0);
        return;
      }

      if (await isServiceReachable(host, port)) {
        if (isConflictOutput(recentOutput)) {
          console.log(
            `[${label}] Existing listener on ${host}:${port} is healthy; treating startup conflict as recovered`
          );
        }
        process.exit(0);
        return;
      }

      if (restartAttempt < maxRestartAttempts) {
        restartAttempt += 1;
        console.warn(
          `[${label}] Service exited without a live listener (code ${code ?? 'unknown'}); restarting ${restartAttempt}/${maxRestartAttempts}`
        );
        setTimeout(launch, Math.min(2000, 250 * restartAttempt));
        return;
      }

      process.exit(code && code !== 0 ? code : 1);
    });
  };

  launch();
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
