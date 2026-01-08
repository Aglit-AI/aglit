#!/usr/bin/env npx tsx
/**
 * Minimal IPC test to debug SDK timeout
 */
import net from 'net';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import os from 'os';

const resolveUserDataPath = (): string => {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    if (override.startsWith('~/')) {
      return path.join(os.homedir(), override.slice(2));
    }
    if (override.startsWith('~')) {
      return path.join(os.homedir(), override.slice(1));
    }
    return override;
  }
  return path.join(os.homedir(), '.aglit-ai');
};

const resolveConfigPath = (): string => {
  const ipcDir = process.env.AGLIT_SDK_IPC_DIR?.trim() || path.join(resolveUserDataPath(), 'ipc');
  return path.join(ipcDir, 'sdk-ipc.json');
};

type IpcConfig = {
  endpoint: string;
  token: string;
};

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

class TestConnection {
  private socket: net.Socket | null = null;
  private pendingResponses = new Map<string, PendingRequest>();
  private buffer = '';
  private readyResolve?: () => void;
  private readyReject?: (error: Error) => void;

  constructor(private config: IpcConfig) {}

  async connect(): Promise<void> {
    console.log('Creating connection to', this.config.endpoint);
    this.socket = net.createConnection(this.config.endpoint);
    this.socket.setEncoding('utf8');

    this.socket.on('connect', () => {
      console.log('Socket connected, sending handshake...');
      const handshake = JSON.stringify({ type: 'handshake', token: this.config.token });
      if (this.socket) {
        this.socket.write(handshake + '\n');
      }
    });

    this.socket.on('data', (chunk: string) => {
      console.log('Data received:', chunk.slice(0, 200));
      this.buffer += chunk;
      const lines = this.buffer.split('\n');
      this.buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.trim()) continue;
        let parsed: any;
        try {
          parsed = JSON.parse(line);
        } catch {
          console.error('Failed to parse:', line);
          continue;
        }
        console.log('Parsed response type:', parsed.type, 'id:', parsed.id, 'ok:', parsed.ok);

        if (parsed.type === 'handshake') {
          if (parsed.ok) {
            console.log('Handshake OK!');
            this.readyResolve?.();
          } else {
            console.log('Handshake failed:', parsed.error);
            this.readyReject?.(new Error(parsed.error));
          }
          continue;
        }

        const pending = this.pendingResponses.get(parsed.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingResponses.delete(parsed.id);
          if (parsed.ok === false) {
            pending.reject(new Error(parsed.error));
          } else {
            pending.resolve(parsed.result);
          }
        }
      }
    });

    this.socket.on('error', (err: Error) => {
      console.error('Socket error:', err);
      this.readyReject?.(err);
    });

    return new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
  }

  async send(request: Record<string, unknown>): Promise<unknown> {
    const id = crypto.randomUUID();
    const payload = { id, request };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingResponses.delete(id);
        reject(new Error('Timeout after 10s'));
      }, 10000);

      this.pendingResponses.set(id, { resolve, reject, timer });
      console.log('Sending request id:', id);
      if (this.socket) {
        this.socket.write(JSON.stringify(payload) + '\n');
      }
    });
  }

  close(): void {
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
  }
}

async function main(): Promise<void> {
  const configPath = resolveConfigPath();
  console.log('Using config path:', configPath);

  const configRaw = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(configRaw) as IpcConfig;
  console.log('Endpoint:', config.endpoint);

  const conn = new TestConnection(config);
  await conn.connect();
  console.log('Connection ready!');

  const result = await conn.send({
    method: 'POST',
    path: '/agents/root-agent/tools/execute',
    body: {
      jsonrpc: '2.0',
      id: 'req-1',
      params: {
        name: 'p1_desktop',
        arguments: {
          action: 'open',
          appId: 'com.github.Electron',
          x_aglit_tool_reason: 'Test'
        }
      },
      context: { sessionId: 'test', agentId: 'root-agent' }
    }
  });

  console.log('Result:', JSON.stringify(result, null, 2).slice(0, 500));
  conn.close();
  process.exit(0);
}

main().catch(e => {
  console.error('Error:', e);
  process.exit(1);
});
