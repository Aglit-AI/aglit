#!/usr/bin/env node

import net from 'net';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';

const debugLogPath = process.env.AGLIT_MCP_BRIDGE_DEBUG_LOG ?? process.env.AGLIT_MCP_BRIDGE_DEBUG_LOG_CONTAINER ?? null;
let appendLog: ((args: unknown[]) => void) | null = null;

if (debugLogPath) {
  appendLog = (args: unknown[]) => {
    try {
      const line = args
        .map(arg => {
          if (typeof arg === 'string') {
            return arg;
          }
          try {
            return JSON.stringify(arg);
          } catch {
            return String(arg);
          }
        })
        .join(' ');
      fs.mkdirSync(path.dirname(debugLogPath), { recursive: true });
      fs.appendFileSync(debugLogPath, `${new Date().toISOString()} ${line}\n`, { encoding: 'utf8' });
    } catch {
      // Ignore logging failures
    }
  };

  const originalError = console.error.bind(console);
  const originalWarn = console.warn.bind(console);

  console.error = (...args: unknown[]) => {
    originalError(...args);
    appendLog?.(args);
  };

  console.warn = (...args: unknown[]) => {
    originalWarn(...args);
    appendLog?.(args);
  };
}

const logDebug = (...args: unknown[]) => {
  appendLog?.(args);
};

const FALLBACK_SCRIPT = path.resolve(path.join(__dirname, '..', 'standalone', 'mcp-stdio-server.js'));

async function main(): Promise<void> {
  logDebug('🔰 [MCP Bridge] Entry start', {
    pid: process.pid,
    nodeVersion: process.version,
  });

  const originalNodeExecutable = process.env.AGLIT_MCP_ORIGINAL_NODE || process.execPath;
  const originalServerPath = process.env.AGLIT_MCP_ORIGINAL_PATH || FALLBACK_SCRIPT;

  const bridgePort = process.env.AGLIT_MCP_BRIDGE_PORT;
  const bridgeHostsEnv = process.env.AGLIT_MCP_BRIDGE_HOSTS || process.env.AGLIT_MCP_BRIDGE_HOST || '';
  const bridgeToken = process.env.AGLIT_MCP_BRIDGE_TOKEN || null;

  const argv = process.argv.slice(2);

  function startFallbackServer(): void {
    const child = spawn(originalNodeExecutable, [originalServerPath, ...argv], {
      stdio: 'inherit',
      env: process.env,
    });

    child.on('exit', (code, signal) => {
      if (signal) {
        process.kill(process.pid, signal);
      } else {
        process.exit(code ?? 0);
      }
    });

    child.on('error', error => {
      console.error('❌ [MCP Bridge] Failed to start fallback MCP server:', error);
      process.exit(1);
    });
  }

  if (!bridgePort) {
    startFallbackServer();
    return;
  }

  const candidateHosts = bridgeHostsEnv
    .split(',')
    .map(host => host.trim())
    .filter(Boolean);

  const extraHostsEnv = process.env.AGLIT_MCP_BRIDGE_EXTRA_HOSTS || '';
  if (extraHostsEnv) {
    candidateHosts.push(
      ...extraHostsEnv
        .split(',')
        .map(entry => entry.trim())
        .filter(Boolean)
    );
  }

  const runtime = (process.env.AGLIT_CONTAINER_RUNTIME || '').toLowerCase();

  const defaultHosts = [
    'host.containers.internal',
    'host.docker.internal',
    'docker.for.mac.host.internal',
    'gateway.containers.internal',
    '127.0.0.1',
  ];

  if (runtime === 'docker') {
    defaultHosts.push('172.17.0.1');
  }

  if (candidateHosts.length === 0) {
    candidateHosts.push(...defaultHosts);
  } else {
    candidateHosts.push(...defaultHosts);
  }

  const normalizedHosts = Array.from(new Set(candidateHosts));
  const connectionTimeoutMs =
    Number.parseInt(process.env.AGLIT_MCP_BRIDGE_TIMEOUT_MS ?? '', 10) || 2000;

  const attemptConnection = (hosts: string[]): void => {
    if (hosts.length === 0) {
      logDebug('🛜 [MCP Bridge] Exhausted host list, falling back to standalone server');
      startFallbackServer();
      return;
    }

    const host = hosts.shift()!;
    console.error(`🔍 [MCP Bridge] Attempting connection to ${host}:${bridgePort}`);
    const socket = net.createConnection({ host, port: Number(bridgePort) });

    let connected = false;
    socket.setTimeout(connectionTimeoutMs);
    socket.on('timeout', () => {
      socket.destroy(new Error(`timeout after ${connectionTimeoutMs}ms`));
    });

    socket.once('connect', () => {
      connected = true;
      logDebug('✅ [MCP Bridge] Connected to host', { host, bridgePort });
      const payload = JSON.stringify({
        token: bridgeToken,
        argv,
      });
      socket.write(`${payload}\n`);
      process.stdin.pipe(socket);
    });

    socket.on('data', chunk => {
      process.stdout.write(chunk);
    });

    socket.on('end', () => {
      process.exit(0);
    });

    socket.on('error', error => {
      if (!connected) {
        logDebug('⚠️ [MCP Bridge] Pre-connect error', { host, message: error?.message ?? String(error) });
        console.error(
          `⚠️ [MCP Bridge] Failed to connect to bridge at ${host}:${bridgePort}:`,
          error?.message ?? error
        );
        attemptConnection(hosts);
        return;
      }

      logDebug('❌ [MCP Bridge] Post-connect error', { host, message: error?.message ?? String(error) });
      console.error('❌ [MCP Bridge] Connection error:', error);
      process.exit(1);
    });

    process.stdin.on('end', () => {
      socket.end();
    });
  };

  console.error(`🔌 [MCP Bridge] Candidate hosts: ${normalizedHosts.join(', ')} (port ${bridgePort})`);
  logDebug('🔌 [MCP Bridge] Candidate hosts', { hosts: normalizedHosts, bridgePort });
  attemptConnection([...normalizedHosts]);
}

void main();
