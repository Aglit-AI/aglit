#!/usr/bin/env node

/**
 * Minimal MCP bridge for container execution.
 * Connects stdin/stdout to a host-launched MCP server over TCP.
 */

import net from 'net';
import fs from 'fs';
import path from 'path';

type LogFn = (args: unknown[]) => void;

const debugLogPath =
  process.env.AGLIT_MCP_BRIDGE_DEBUG_LOG_CONTAINER ??
  process.env.AGLIT_MCP_BRIDGE_DEBUG_LOG ??
  null;

let appendLog: LogFn | null = null;

if (debugLogPath) {
  appendLog = (args: unknown[]): void => {
    try {
      const serialized = args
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
      fs.appendFileSync(
        debugLogPath,
        `${new Date().toISOString()} ${serialized}\n`,
        { encoding: 'utf8' }
      );
    } catch {
      /* ignore logging errors */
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

const logDebug = (...args: unknown[]): void => {
  appendLog?.(args);
};

logDebug('🔰 [MCP Bridge] Entry start', {
  pid: process.pid,
  nodeVersion: process.version
});

const parseHosts = (): string[] => {
  const hostEnv =
    process.env.AGLIT_MCP_BRIDGE_HOSTS || process.env.AGLIT_MCP_BRIDGE_HOST || '';
  const extraEnv = process.env.AGLIT_MCP_BRIDGE_EXTRA_HOSTS || '';

  const normalized = new Set<string>();

  const addHosts = (value: string): void => {
    value
      .split(',')
      .map(entry => entry.trim())
      .filter(Boolean)
      .forEach(entry => normalized.add(entry));
  };

  addHosts(hostEnv);
  addHosts(extraEnv);

  const runtime = (process.env.AGLIT_CONTAINER_RUNTIME || '').toLowerCase();

  const defaults = [
    'host.containers.internal',
    'host.docker.internal',
    'docker.for.mac.host.internal',
    'gateway.containers.internal',
    '127.0.0.1'
  ];

  if (runtime === 'docker') {
    defaults.push('172.17.0.1');
  }

  defaults.forEach(entry => normalized.add(entry));

  return Array.from(normalized);
};

const bridgePort = process.env.AGLIT_MCP_BRIDGE_PORT;
const bridgeToken = process.env.AGLIT_MCP_BRIDGE_TOKEN ?? null;
const connectionTimeoutMs =
  Number.parseInt(process.env.AGLIT_MCP_BRIDGE_TIMEOUT_MS ?? '', 10) || 2000;

if (!bridgePort) {
  console.error('❌ [MCP Bridge] Missing AGLIT_MCP_BRIDGE_PORT environment variable.');
  process.exit(1);
}

const hosts = parseHosts();
logDebug('🔌 [MCP Bridge] Candidate hosts', { hosts, bridgePort });

const argv = process.argv.slice(2);

const attemptConnection = (hostList: string[]): void => {
  if (hostList.length === 0) {
    console.error('❌ [MCP Bridge] Unable to connect to any bridge host.');
    process.exit(1);
  }

  const host = hostList.shift()!;
  console.error(`🔍 [MCP Bridge] Attempting connection to ${host}:${bridgePort}`);

  const socket = net.createConnection({ host, port: Number(bridgePort) });
  let connected = false;

  socket.setTimeout(connectionTimeoutMs);

  socket.once('connect', () => {
    connected = true;
    socket.setTimeout(0);
    const payload = JSON.stringify({
      token: bridgeToken,
      argv
    });
    logDebug('✅ [MCP Bridge] Connected to host, sending handshake', {
      host,
      bridgePort,
      argv
    });
    socket.write(`${payload}\n`, error => {
      if (error) {
        console.error('❌ [MCP Bridge] Failed to send handshake payload:', error);
        socket.destroy(error);
        return;
      }
      if (!process.stdin.destroyed) {
        process.stdin.pipe(socket);
      }
    });
  });

  socket.on('data', chunk => {
    if (!connected) {
      logDebug('📥 [MCP Bridge] Received data before connect', { host, length: chunk.length });
    }
    process.stdout.write(chunk);
  });

  socket.on('end', () => {
    logDebug('ℹ️ [MCP Bridge] Remote closed connection');
    process.exit(0);
  });

  socket.on('timeout', () => {
    console.error(`⏱️ [MCP Bridge] Connection attempt to ${host}:${bridgePort} timed out after ${connectionTimeoutMs}ms`);
    socket.destroy(new Error(`timeout after ${connectionTimeoutMs}ms`));
  });

  socket.on('error', error => {
    if (!connected) {
      logDebug('⚠️ [MCP Bridge] Pre-connect error', {
        host,
        message: (error as Error)?.message ?? String(error)
      });
      attemptConnection(hostList);
      return;
    }

    console.error('❌ [MCP Bridge] Connection error:', error);
    process.exit(1);
  });

  process.stdin.on('end', () => {
    socket.end();
  });

  process.stdin.on('error', error => {
    console.error('⚠️ [MCP Bridge] stdin error:', error);
    socket.destroy(error);
  });
};

attemptConnection([...hosts]);
