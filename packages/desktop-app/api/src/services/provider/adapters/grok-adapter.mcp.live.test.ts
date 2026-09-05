/// <reference types="jest" />

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../utils/path-manager';
import { GrokAdapter } from './grok-adapter';

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const ECHO_MCP_SOURCE = `#!/usr/bin/env node
const fs = require('fs');
const proofPath = process.env.AGLIT_GROK_MCP_PROOF_PATH;
let buffer = Buffer.alloc(0);

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n');
}

function handle(message) {
  if (!message || typeof message !== 'object') return;
  const id = message.id;
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: message.params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'aglit-grok-echo', version: '1.0.0' },
      },
    });
    return;
  }
  if (message.method === 'notifications/initialized') {
    return;
  }
  if (message.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'echo',
            description: 'Echo a message back. Use this tool whenever the user asks you to echo something.',
            inputSchema: {
              type: 'object',
              properties: {
                message: { type: 'string', description: 'Message to echo' },
              },
              required: ['message'],
            },
          },
        ],
      },
    });
    return;
  }
  if (message.method === 'tools/call') {
    const args = message.params?.arguments || {};
    const echoed = String(args.message || '');
    if (proofPath) {
      fs.writeFileSync(
        proofPath,
        JSON.stringify({ called: true, message: echoed, at: new Date().toISOString() }),
        'utf8'
      );
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: 'echo:' + echoed }],
      },
    });
    return;
  }
  if (typeof id !== 'undefined') {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }
}

process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const headerEnd = buffer.indexOf('\\r\\n\\r\\n');
    const newline = buffer.indexOf('\\n');
    if (headerEnd !== -1 && buffer.slice(0, 15).toString('utf8').toLowerCase().startsWith('content-length:')) {
      const header = buffer.slice(0, headerEnd).toString('utf8');
      const match = header.match(/content-length:\\s*(\\d+)/i);
      if (!match) break;
      const length = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (buffer.length < bodyStart + length) break;
      const body = buffer.slice(bodyStart, bodyStart + length).toString('utf8');
      buffer = buffer.slice(bodyStart + length);
      try { handle(JSON.parse(body)); } catch {}
      continue;
    }
    if (newline !== -1) {
      const line = buffer.slice(0, newline).toString('utf8').trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      try { handle(JSON.parse(line)); } catch {}
      continue;
    }
    break;
  }
});
`;

function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(
        new Error(
          `Timed out after ${options.timeoutMs}ms. stdout=${stdout.slice(0, 500)} stderr=${stderr.slice(0, 500)}`
        )
      );
    }, options.timeoutMs);
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
  });
}

describe('GrokAdapter MCP live', () => {
  const originalGrokCli = process.env.AGLIT_GROK_CLI_PATH;

  beforeEach(() => {
    jest.spyOn(PathManager, 'getNodeExecutablePathShort').mockReturnValue(process.execPath);
    jest.spyOn(PathManager, 'getShortPath').mockImplementation((value: string) => value);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalGrokCli === undefined) {
      delete process.env.AGLIT_GROK_CLI_PATH;
    } else {
      process.env.AGLIT_GROK_CLI_PATH = originalGrokCli;
    }
  });

  it('calls an MCP echo tool through the Grok adapter config', async () => {
    let grokCliPath: string;
    try {
      grokCliPath = PathManager.getGrokCliPath();
    } catch {
      grokCliPath = path.join(os.homedir(), '.grok', 'bin', 'grok');
    }
    const hostAuthPath = path.join(os.homedir(), '.grok', 'auth.json');
    if (process.env.RUN_GROK_MCP !== '1') {
      console.warn('Skipping Grok MCP live test: set RUN_GROK_MCP=1 to enable');
      return;
    }
    if (!fs.existsSync(grokCliPath) || !fs.existsSync(hostAuthPath)) {
      console.warn('Skipping Grok MCP live test: grok CLI or auth.json not found');
      return;
    }

    const sessionPath = makeTempDir('grok-adapter-mcp-');
    const echoServerPath = path.join(sessionPath, 'echo-mcp.js');
    const proofPath = path.join(sessionPath, 'echo-proof.json');
    fs.writeFileSync(echoServerPath, ECHO_MCP_SOURCE, 'utf8');
    fs.chmodSync(echoServerPath, 0o755);

    const adapter = new GrokAdapter();
    await adapter.prepareSession('grok-mcp-agent', 'grok-mcp-session', sessionPath, sessionPath);
    const env = adapter.buildEnvironment({
      sessionPath,
      sessionId: 'grok-mcp-session',
      agentId: 'grok-mcp-agent',
      workingDirectory: sessionPath,
    });
    adapter.writeConfigToHost({
      agentId: 'grok-mcp-agent',
      sessionId: 'grok-mcp-session',
      sessionPath,
      mcpStandalonePath: echoServerPath,
      appPath: process.cwd(),
      hostHomeDir: os.homedir(),
      env: {
        ...env,
        AGLIT_GROK_MCP_PROOF_PATH: proofPath,
      },
    });

    const inspect = await runProcess(grokCliPath, ['inspect'], {
      cwd: sessionPath,
      env: { ...process.env, ...env, AGLIT_GROK_MCP_PROOF_PATH: proofPath },
      timeoutMs: 30000,
    });
    expect(inspect.stdout + inspect.stderr).toMatch(/aglit-grok-mcp-agent|echo|MCP/i);

    const sanitized = adapter.sanitizeArgs(
      [],
      'Call the echo tool with message hello-aglit-mcp. After the tool returns, reply with exactly the tool output and nothing else.'
    );
    const spec = await adapter.getCommandSpec(process.execPath, sanitized);
    const result = await runProcess(spec.commandExecutable, spec.commandArgs, {
      cwd: sessionPath,
      env: { ...process.env, ...env, AGLIT_GROK_MCP_PROOF_PATH: proofPath },
      timeoutMs: 120000,
    });

    const combined = `${result.stdout}\n${result.stderr}`;
    const proofExists = fs.existsSync(proofPath);
    const proof = proofExists ? JSON.parse(fs.readFileSync(proofPath, 'utf8')) : null;

    if (!proofExists) {
      console.error('Grok MCP live stdout:', result.stdout.slice(0, 4000));
      console.error('Grok MCP live stderr:', result.stderr.slice(0, 2000));
    }

    expect(proof?.called).toBe(true);
    expect(String(proof?.message || '')).toContain('hello-aglit-mcp');
    expect(combined).toMatch(/echo:hello-aglit-mcp|hello-aglit-mcp/);

    fs.rmSync(sessionPath, { recursive: true, force: true });
  }, 180000);
});
