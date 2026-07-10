import { callLocalSdkIpc } from '../../../../../sdk/src/ipc-client';

const ORIGINAL_ENV = {
  AGLIT_SDK_HTTP_BASE_URL: process.env.AGLIT_SDK_HTTP_BASE_URL,
  AGLIT_SDK_TRANSPORT: process.env.AGLIT_SDK_TRANSPORT,
  AGLIT_SDK_IPC_CONFIG_PATH: process.env.AGLIT_SDK_IPC_CONFIG_PATH,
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

describe('local SDK transport selection', () => {
  const missingIpcConfigPath = '/tmp/aglit-sdk-ipc-config-required-for-ipc.json';

  afterEach(() => {
    global.fetch = ORIGINAL_FETCH;
    restoreEnv();
  });

  it('uses localhost HTTP by default without requiring an IPC config', async () => {
    const port = 49117;
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, via: 'http' }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;

    delete process.env.AGLIT_SDK_TRANSPORT;
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = '/tmp/aglit-sdk-ipc-config-that-should-not-be-read.json';
    process.env.AGLIT_SDK_HTTP_BASE_URL = `http://127.0.0.1:${port}`;

    await expect(
      callLocalSdkIpc(
        {
          method: 'POST',
          path: '/agents/root-agent/tools/execute',
          body: { jsonrpc: '2.0', id: '1' },
        },
        { timeoutMs: 1_000 }
      )
    ).resolves.toEqual({ ok: true, via: 'http' });

    expect(fetchMock).toHaveBeenCalledWith(`http://127.0.0.1:${port}/agents/root-agent/tools/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: '1' }),
      signal: expect.any(AbortSignal),
    });
  });

  it('keeps IPC as an explicit opt-in transport', async () => {
    process.env.AGLIT_SDK_TRANSPORT = 'ipc';
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = missingIpcConfigPath;
    process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:1';

    await expect(
      callLocalSdkIpc(
        {
          method: 'GET',
          path: '/health',
        },
        { configPath: missingIpcConfigPath, timeoutMs: 50 }
      )
    ).rejects.toThrow(/Local SDK IPC config not found/);
  });
});
