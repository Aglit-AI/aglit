#!/usr/bin/env node

const net = require('net');

function parseArgs(argv) {
  const parsed = {
    label: 'dev-service',
    host: '127.0.0.1',
    port: null,
    timeoutMs: 180000,
    intervalMs: 500,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];
    if (token === '--label' && next) {
      parsed.label = next;
      index += 1;
      continue;
    }
    if (token === '--host' && next) {
      parsed.host = next;
      index += 1;
      continue;
    }
    if (token === '--port' && next) {
      parsed.port = Number.parseInt(next, 10);
      index += 1;
      continue;
    }
    if (token === '--timeout-ms' && next) {
      parsed.timeoutMs = Number.parseInt(next, 10);
      index += 1;
      continue;
    }
    if (token === '--interval-ms' && next) {
      parsed.intervalMs = Number.parseInt(next, 10);
      index += 1;
    }
  }

  return parsed;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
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
        // Ignore socket cleanup errors.
      }
      resolve(value);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function main() {
  const { label, host, port, timeoutMs, intervalMs } = parseArgs(process.argv.slice(2));
  if (!Number.isFinite(port) || port <= 0) {
    console.error(`[${label}] Missing valid --port`);
    process.exit(1);
  }

  const startedAt = Date.now();
  process.stdout.write(`[${label}] Waiting for ${host}:${port}`);
  while (Date.now() - startedAt < timeoutMs) {
    // eslint-disable-next-line no-await-in-loop
    if (await canConnect(host, port)) {
      process.stdout.write(`\n[${label}] Ready on ${host}:${port}\n`);
      return;
    }
    process.stdout.write('.');
    // eslint-disable-next-line no-await-in-loop
    await sleep(intervalMs);
  }

  process.stdout.write('\n');
  console.error(`[${label}] Timed out waiting for ${host}:${port}`);
  process.exit(1);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
