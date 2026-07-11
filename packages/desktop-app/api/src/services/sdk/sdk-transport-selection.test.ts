import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

type LocalClientModule = typeof import('../../../../../sdk/src/local-client');
type IpcClientModule = typeof import('../../../../../sdk/src/ipc-client');

const ORIGINAL_ENV = {
  AGLIT_SDK_HTTP_BASE_URL: process.env.AGLIT_SDK_HTTP_BASE_URL,
  AGLIT_SDK_TRANSPORT: process.env.AGLIT_SDK_TRANSPORT,
  AGLIT_SDK_IPC_CONFIG_PATH: process.env.AGLIT_SDK_IPC_CONFIG_PATH,
  AGLIT_SDK_BYPASS_XPC: process.env.AGLIT_SDK_BYPASS_XPC,
  AGLIT_RUNTIME_SUPERVISOR_PORT: process.env.AGLIT_RUNTIME_SUPERVISOR_PORT,
  PORT: process.env.PORT,
  SERVER_PORT: process.env.SERVER_PORT,
};
const ORIGINAL_FETCH = global.fetch;

const restoreEnv = () => {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
};

const startIpcServer = async (endpoint: string, token: string, generation: string) => {
  fs.rmSync(endpoint, { force: true });
  const sockets = new Set<net.Socket>();
  const events: string[] = [];
  let disconnectNextHandshake = false;
  let disconnectNextRequest = false;
  const server = net.createServer(socket => {
    events.push('connected');
    sockets.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', chunk => {
      events.push(`data:${String(chunk).trim()}`);
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const payload = JSON.parse(line);
        if (payload.type === 'handshake') {
          if (disconnectNextHandshake) {
            disconnectNextHandshake = false;
            events.push('disconnect-next-handshake');
            socket.destroy();
            continue;
          }
          socket.write(`${JSON.stringify({ type: 'handshake', ok: payload.token === token })}\n`);
          continue;
        }
        if (disconnectNextRequest) {
          disconnectNextRequest = false;
          events.push('disconnect-next-request');
          socket.destroy();
          continue;
        }
        socket.write(
          `${JSON.stringify({
            id: payload.id,
            ok: true,
            result: { generation, path: payload.request?.path },
          })}\n`
        );
      }
    });
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, resolve);
  });
  return {
    events,
    disconnectNextHandshake: () => {
      disconnectNextHandshake = true;
    },
    disconnectNextRequest: () => {
      disconnectNextRequest = true;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
      fs.rmSync(endpoint, { force: true });
    },
  };
};

describe('local SDK transport selection', () => {
  let tempDir: string;
  const servers: Array<{ close: () => Promise<void> }> = [];
  let callLocalSdk: LocalClientModule['callLocalSdk'];
  let callLocalSdkIpc: IpcClientModule['callLocalSdkIpc'];
  let closeLocalSdkIpcConnections: IpcClientModule['closeLocalSdkIpcConnections'];

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-transport-'));
    delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    delete process.env.AGLIT_SDK_TRANSPORT;
    delete process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
    delete process.env.PORT;
    delete process.env.SERVER_PORT;
    process.env.AGLIT_SDK_BYPASS_XPC = '1';
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(tempDir, 'sdk-ipc.json');

    jest.resetModules();
    ({ callLocalSdk } = await import('../../../../../sdk/src/local-client'));
    ({ callLocalSdkIpc, closeLocalSdkIpcConnections } = await import(
      '../../../../../sdk/src/ipc-client'
    ));
  });

  afterEach(async () => {
    closeLocalSdkIpcConnections();
    await Promise.all(servers.splice(0).map(server => server.close()));
    global.fetch = ORIGINAL_FETCH;
    restoreEnv();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const publishConfig = (endpoint: string, token: string) => {
    fs.writeFileSync(
      process.env.AGLIT_SDK_IPC_CONFIG_PATH!,
      JSON.stringify({ version: 1, transport: 'unix', endpoint, token })
    );
  };

  it('uses IPC when explicitly requested and reconnects when a promoted generation republishes config', async () => {
    if (process.platform === 'win32') return;
    process.env.AGLIT_SDK_TRANSPORT = 'ipc';
    const firstEndpoint = path.join(tempDir, 'sdk-first.sock');
    const secondEndpoint = path.join(tempDir, 'sdk-second.sock');
    const first = await startIpcServer(firstEndpoint, 'token-first', 'first');
    servers.push(first);
    publishConfig(firstEndpoint, 'token-first');

    await expect(
      callLocalSdkIpc({ method: 'GET', path: '/health' }, { timeoutMs: 1_000 })
    ).resolves.toEqual({ generation: 'first', path: '/health' });

    const second = await startIpcServer(secondEndpoint, 'token-second', 'second');
    servers.push(second);
    first.disconnectNextRequest();
    const reconnectingCall = callLocalSdkIpc(
      { method: 'GET', path: '/health' },
      { timeoutMs: 1_000 }
    );
    setTimeout(() => publishConfig(secondEndpoint, 'token-second'), 50);
    await expect(reconnectingCall).resolves.toEqual({ generation: 'second', path: '/health' });
    expect(first.events).toContain('disconnect-next-request');
    expect(second.events).toContain('connected');
  }, 20_000);

  it('settles a closed handshake and reconnects to the promoted generation', async () => {
    if (process.platform === 'win32') return;
    process.env.AGLIT_SDK_TRANSPORT = 'ipc';
    const firstEndpoint = path.join(tempDir, 'sdk-handshake-first.sock');
    const secondEndpoint = path.join(tempDir, 'sdk-handshake-second.sock');
    const first = await startIpcServer(firstEndpoint, 'token-first', 'first');
    const second = await startIpcServer(secondEndpoint, 'token-second', 'second');
    servers.push(first, second);
    publishConfig(firstEndpoint, 'token-first');
    first.disconnectNextHandshake();

    const reconnectingCall = callLocalSdkIpc(
      { method: 'GET', path: '/health' },
      { timeoutMs: 1_000 }
    );
    setTimeout(() => publishConfig(secondEndpoint, 'token-second'), 50);

    await expect(reconnectingCall).resolves.toEqual({ generation: 'second', path: '/health' });
    expect(first.events).toContain('disconnect-next-handshake');
    expect(second.events).toContain('connected');
  }, 10_000);

  it('uses the stable supervisor HTTP endpoint by default and forwards the SDK auth token', async () => {
    const port = 49118;
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, via: 'http' }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = String(port);
    publishConfig(path.join(tempDir, 'unused.sock'), 'token-http');

    await expect(
      callLocalSdk(
        {
          method: 'POST',
          path: '/agents/root-agent/tools/execute',
          body: { jsonrpc: '2.0', id: '1' },
        },
        { timeoutMs: 1_000 }
      )
    ).resolves.toEqual({ ok: true, via: 'http' });

    expect(fetchMock).toHaveBeenCalledWith(
      `http://127.0.0.1:${port}/agents/root-agent/tools/execute`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-aglit-sdk-authorization': 'token-http',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: '1' }),
        signal: expect.any(AbortSignal),
      }
    );
  });

  it('rejects unknown transport values instead of silently falling back to HTTP', async () => {
    process.env.AGLIT_SDK_TRANSPORT = 'automatic-magic';
    await expect(
      callLocalSdk({ method: 'GET', path: '/health' }, { timeoutMs: 50 })
    ).rejects.toThrow(/Unsupported AGLIT_SDK_TRANSPORT/);
  });
});
