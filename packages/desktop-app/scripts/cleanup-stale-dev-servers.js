#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT_ENV_PATH = path.resolve(__dirname, '..', '..', '..', '.env.development');

const readEnvFile = filePath => {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const env = {};
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex === -1) {
        continue;
      }
      const key = trimmed.slice(0, eqIndex).trim();
      const value = trimmed.slice(eqIndex + 1).trim();
      if (key) {
        env[key] = value;
      }
    }
    return env;
  } catch {
    return {};
  }
};

const fileEnv = readEnvFile(ROOT_ENV_PATH);
const resolvePort = (...candidates) => {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const parsed = Number.parseInt(candidate, 10);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }
  return null;
};

const remoteChatPort = resolvePort(process.env.REMOTE_CHAT_PORT, fileEnv.REMOTE_CHAT_PORT, '49119');
const serverPort = resolvePort(
  process.env.SERVER_PORT,
  process.env.PORT,
  fileEnv.SERVER_PORT,
  fileEnv.PORT,
  '49117'
);

const listListeners = port => {
  if (!port) {
    return [];
  }
  try {
    const output = execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN`, {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    if (!output) {
      return [];
    }
    const lines = output.split('\n').slice(1);
    return lines
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        const parts = line.split(/\s+/);
        return { pid: Number.parseInt(parts[1], 10), command: parts[0] };
      })
      .filter(entry => Number.isFinite(entry.pid));
  } catch (error) {
    if (error && typeof error.status === 'number' && error.status === 1) {
      return [];
    }
    console.warn('[dev-guard] Unable to inspect port', port, error?.message || error);
    return [];
  }
};

const getCommandLine = pid => {
  try {
    return execSync(`ps -p ${pid} -o command=`, {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch {
    return '';
  }
};

const isApiDevServer = commandLine => commandLine.replace(/\\/g, '/').includes('api/dev-server.ts');

const isAlive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const terminateProcess = async (pid, reason) => {
  console.log(`[dev-guard] Stopping ${pid} (${reason})`);
  try {
    process.kill(pid, 'SIGTERM');
  } catch (error) {
    console.warn(`[dev-guard] Failed to SIGTERM ${pid}:`, error?.message || error);
    return;
  }
  await delay(500);
  if (isAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
      console.log(`[dev-guard] SIGKILL sent to ${pid}`);
    } catch (error) {
      console.warn(`[dev-guard] Failed to SIGKILL ${pid}:`, error?.message || error);
    }
  }
};

const ports = [remoteChatPort, serverPort].filter(Boolean);
const seenPids = new Set();

const main = async () => {
  for (const port of ports) {
    const listeners = listListeners(port);
    for (const listener of listeners) {
      if (seenPids.has(listener.pid)) {
        continue;
      }
      seenPids.add(listener.pid);
      const commandLine = getCommandLine(listener.pid);
      if (isApiDevServer(commandLine)) {
        await terminateProcess(listener.pid, `api/dev-server.ts on port ${port}`);
      }
    }
  }
};

main().catch(error => {
  console.warn('[dev-guard] Failed to clean stale dev servers:', error?.message || error);
});
