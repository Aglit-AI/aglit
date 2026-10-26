#!/usr/bin/env node

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const DEFAULT_PACKAGE = process.env.AGLIT_IOS_APPIUM_MCP_PACKAGE || 'appium-mcp@1.92.2';
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

class AppiumMcpClient {
  constructor(options = {}) {
    this.packageName = options.packageName || DEFAULT_PACKAGE;
    this.requestTimeoutMs = options.requestTimeoutMs || DEFAULT_REQUEST_TIMEOUT_MS;
    this.child = null;
    this.initialized = false;
    this.spawn = options.spawn || spawn;
    this.nextId = 1;
    this.pending = new Map();
    this.stderrTail = [];
    this.startPromise = null;
  }

  async start() {
    if (this.startPromise) return await this.startPromise;
    if (this.child && !this.child.killed && this.initialized) return;
    this.startPromise = this.startInternal();
    try {
      await this.startPromise;
    } catch (error) {
      await this.close();
      throw error;
    } finally {
      this.startPromise = null;
    }
  }

  async startInternal() {
    const installedManifest = path.join(__dirname, 'node_modules', 'appium-mcp', 'package.json');
    if (!fs.existsSync(installedManifest)) {
      throw new Error('Install the pinned iPhone bridge Appium dependency before starting input');
    }
    if (JSON.parse(fs.readFileSync(installedManifest, 'utf8')).version !== '1.92.2') {
      throw new Error('The focused phone input adapter requires appium-mcp 1.92.2');
    }
    const command = process.execPath;
    const args = [path.join(__dirname, 'appium-secure-server.mjs')];
    const child = this.spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NO_UI: 'true',
        APPIUM_MCP_ON_CLIENT_DISCONNECT: 'skip',
        APPIUM_MCP_DOCS_ENABLED: 'false',
      },
    });
    this.child = child;

    const stdout = readline.createInterface({ input: this.child.stdout });
    stdout.on('line', line => this.handleLine(line));
    this.child.stderr.on('data', chunk => {
      const lines = String(chunk)
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
      this.stderrTail.push(...lines);
      if (this.stderrTail.length > 80) this.stderrTail.splice(0, this.stderrTail.length - 80);
    });
    this.child.once('exit', (code, signal) => {
      if (this.child !== child) return;
      const error = new Error(
        `Appium MCP exited (${signal || code || 0}): ${this.stderrTail.slice(-8).join(' | ')}`
      );
      for (const request of this.pending.values()) {
        clearTimeout(request.timeout);
        request.reject(error);
      }
      this.pending.clear();
      this.child = null;
      this.initialized = false;
    });

    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'aglit-ios-bridge', version: '1.0.0' },
    });
    this.initialized = true;
    this.notify('notifications/initialized', {});
  }

  handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id === undefined || message.id === null) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timeout);
    if (message.error) {
      pending.reject(new Error(message.error.message || JSON.stringify(message.error)));
      return;
    }
    pending.resolve(message.result);
  }

  send(message) {
    if (!this.child?.stdin?.writable) throw new Error('Appium MCP is not running');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  notify(method, params) {
    this.send({ jsonrpc: '2.0', method, params });
  }

  async request(method, params, timeoutMs = this.requestTimeoutMs) {
    if (method !== 'initialize') await this.start();
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `Appium MCP ${method} timed out after ${timeoutMs}ms: ${this.stderrTail.slice(-5).join(' | ')}`
          )
        );
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  async listTools() {
    return await this.request('tools/list', {});
  }

  async callTool(name, args, timeoutMs) {
    return await this.request('tools/call', { name, arguments: args }, timeoutMs);
  }

  async close() {
    if (!this.child) return;
    const child = this.child;
    this.child = null;
    this.initialized = false;
    for (const request of this.pending.values()) {
      clearTimeout(request.timeout);
      request.reject(new Error('Appium MCP client closed'));
    }
    this.pending.clear();
    child.stdin.end();
    child.kill('SIGTERM');
  }
}

module.exports = { AppiumMcpClient, DEFAULT_PACKAGE };

if (require.main === module) {
  const client = new AppiumMcpClient({ requestTimeoutMs: 60_000 });
  const command = process.argv[2] || 'list';
  client
    .start()
    .then(() => {
      if (command === 'call') {
        const toolName = process.argv[3];
        if (!toolName) throw new Error('Usage: appium-mcp-client.js call <tool> [json-args]');
        const args = process.argv[4] ? JSON.parse(process.argv[4]) : {};
        return client.callTool(toolName, args, 120_000);
      }
      if (command === 'sequence') {
        const steps = JSON.parse(process.argv[3] || '[]');
        if (!Array.isArray(steps)) throw new Error('sequence expects a JSON array');
        return steps.reduce(async (resultsPromise, step) => {
          const results = await resultsPromise;
          const result = await client.callTool(
            step.name,
            step.arguments || {},
            step.timeoutMs || 120_000
          );
          results.push({ name: step.name, result });
          return results;
        }, Promise.resolve([]));
      }
      return client.listTools();
    })
    .then(result => {
      const output =
        command === 'list' ? (Array.isArray(result?.tools) ? result.tools : []) : result;
      process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    })
    .finally(() => client.close())
    .catch(error => {
      process.stderr.write(`${error.stack || error}\n`);
      process.exitCode = 1;
    });
}
