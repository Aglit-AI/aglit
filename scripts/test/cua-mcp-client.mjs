import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_PLUGIN_DIR = path.join(os.homedir(), '.codex', 'computer-use');
const DEFAULT_CLIENT_RELATIVE_PATH =
  'Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient';
const DEFAULT_CODEX_CLI_PATH = '/Applications/Codex.app/Contents/Resources/codex';
const DEFAULT_PATH =
  '/Applications/Codex.app/Contents/Resources:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin';

const resolveDefaultClientLocation = (pluginDir) => {
  const pluginDirs = [
    pluginDir,
    path.join(os.homedir(), '.codex', 'plugins', 'cache', 'openai-bundled', 'computer-use', '1.0.799'),
    path.join(
      os.homedir(),
      '.codex',
      '.tmp',
      'bundled-marketplaces',
      'openai-bundled',
      'plugins',
      'computer-use'
    ),
  ];
  const resolvedPluginDir =
    pluginDirs.find(candidate => fs.existsSync(path.join(candidate, DEFAULT_CLIENT_RELATIVE_PATH))) ??
    pluginDirs[0];
  return {
    pluginDir: resolvedPluginDir,
    clientPath: path.join(resolvedPluginDir, DEFAULT_CLIENT_RELATIVE_PATH),
  };
};

export class CuaMcpClient {
  constructor(options = {}) {
    const requestedPluginDir = options.pluginDir ?? process.env.CUA_PLUGIN_DIR ?? DEFAULT_PLUGIN_DIR;
    const defaultLocation = resolveDefaultClientLocation(requestedPluginDir);
    this.pluginDir = options.pluginDir ?? process.env.CUA_PLUGIN_DIR ?? defaultLocation.pluginDir;
    this.clientPath =
      options.clientPath ?? process.env.CUA_CLIENT_PATH ?? defaultLocation.clientPath;
    this.requestTimeoutMs = Number(options.requestTimeoutMs ?? process.env.CUA_TIMEOUT_MS ?? 90000);
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.child = null;
  }

  async start() {
    if (this.child) {
      return;
    }
    if (!fs.existsSync(this.clientPath)) {
      throw new Error(`CUA MCP client not found at ${this.clientPath}`);
    }
    this.child = spawn(this.clientPath, ['mcp'], {
      cwd: this.pluginDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CODEX_CLI_PATH: process.env.CODEX_CLI_PATH || DEFAULT_CODEX_CLI_PATH,
        PATH: process.env.CUA_PATH || process.env.PATH_FOR_CUA || DEFAULT_PATH,
      },
    });

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => this.handleStdout(chunk));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', chunk => {
      if (process.env.CUA_DEBUG_STDERR === '1') {
        process.stderr.write(chunk);
      }
    });
    this.child.on('error', error => {
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timeout);
        entry.reject(error);
      }
      this.pending.clear();
      this.child = null;
    });
    this.child.on('exit', (code, signal) => {
      const error = new Error(`CUA MCP client exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`);
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timeout);
        entry.reject(error);
      }
      this.pending.clear();
      this.child = null;
    });

    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'aglit-cua-smoke', version: '0' },
    });
    this.notify('notifications/initialized', {});
  }

  handleStdout(chunk) {
    this.buffer += chunk;
    for (;;) {
      const newlineIndex = this.buffer.indexOf('\n');
      if (newlineIndex < 0) {
        break;
      }
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (!line) {
        continue;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id === undefined) {
        continue;
      }
      const entry = this.pending.get(message.id);
      if (!entry) {
        continue;
      }
      clearTimeout(entry.timeout);
      this.pending.delete(message.id);
      if (message.error) {
        entry.reject(new Error(JSON.stringify(message.error)));
      } else {
        entry.resolve(message.result);
      }
    }
  }

  request(method, params = {}) {
    if (!this.child?.stdin.writable) {
      throw new Error('CUA MCP client is not running');
    }
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        this.killChildProcessTree();
        reject(new Error(`CUA MCP request timed out: ${method}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  notify(method, params = {}) {
    if (!this.child?.stdin.writable) {
      throw new Error('CUA MCP client is not running');
    }
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async callTool(name, argumentsObject = {}) {
    const result = await this.request('tools/call', {
      name,
      arguments: argumentsObject,
    });
    if (result?.isError) {
      const text = getContentText(result);
      throw new Error(text || `CUA tool failed: ${name}`);
    }
    const text = getContentText(result);
    if (/Computer Use is not active/i.test(text)) {
      throw new Error(text);
    }
    return result;
  }

  getAppState(app) {
    return this.callTool('get_app_state', { app });
  }

  click(app, argumentsObject) {
    return this.callTool('click', { app, ...argumentsObject });
  }

  pressKey(app, key) {
    return this.callTool('press_key', { app, key });
  }

  typeText(app, text) {
    return this.callTool('type_text', { app, text });
  }

  async close() {
    if (!this.child) {
      return;
    }
    const child = this.child;
    const exit = once(child, 'exit');
    child.stdin.end();
    setTimeout(() => this.killChildProcessTree(child.pid), 500).unref();
    await exit.catch(() => {});
  }

  killChildProcessTree(rootPid = this.child?.pid) {
    if (!rootPid) {
      return;
    }
    let childPids = [];
    try {
      childPids = execFileSync('pgrep', ['-P', String(rootPid)], { encoding: 'utf8' })
        .split(/\s+/)
        .filter(Boolean)
        .map(value => Number(value))
        .filter(value => Number.isInteger(value) && value > 0);
    } catch {
      childPids = [];
    }
    for (const childPid of childPids) {
      this.killChildProcessTree(childPid);
    }
    try {
      process.kill(rootPid);
    } catch {
      // Already exited.
    }
  }
}

export function getContentText(result) {
  return (
    result?.content
      ?.filter(item => item?.type === 'text' && typeof item.text === 'string')
      .map(item => item.text)
      .join('\n') ?? ''
  );
}

export function getFirstImageContent(result) {
  return result?.content?.find(item => typeof item?.data === 'string') ?? null;
}

export function findElementIndexByText(appStateText, textOrPattern) {
  const pattern =
    textOrPattern instanceof RegExp
      ? textOrPattern
      : new RegExp(escapeRegExp(String(textOrPattern)), 'i');
  for (const line of String(appStateText || '').split('\n')) {
    if (!pattern.test(line)) {
      continue;
    }
    const match = line.match(/^\s*(\d+)\s+/);
    if (match) {
      return match[1];
    }
  }
  return null;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
