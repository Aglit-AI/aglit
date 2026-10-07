import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';

// Keep unrelated deployment, workspace and tunnel services outside this route test.
for (const dependency of [
  './runtime-recovery-seed', './provider-invocation-registry', './coalesced-state-writer',
  '../core/process-startup-readiness', './mcp-canary-sdk-config',
  '@aglit-ai/crypto', '@aglit-ai/crypto/managed-device-request',
  './publisher-input-coalescing', './upgrade-socket-lifecycle',
  './generation-profile-retention', './verified-generation-retirement',
  './runtime-generation-electron-helper', '../../standalone/mcp-http-discovery',
  './managed-chrome-extension-readiness', './candidate-desktop-client',
  '../../config/remote-config', '../../utils/fetch', '../../utils/path-manager',
  '../../utils/mcp-deploy-canary-policy', '../workspace/workspace-service',
  '../../utils/provider-cli-process', '../../utils/remote-access-server-timeouts',
  '../remote/tunnel-providers/try-cloudflare-tunnel-provider', '../core/file-storage-manager',
  '../sdk/local-sdk-generation-config', '../../build-info', './managed-chrome-extension',
]) {
  jest.doMock(dependency, () => ({}), { virtual: true });
}
const { RuntimeGenerationSupervisor } = require('./runtime-generation-supervisor');

const request = {
  agentId: 'agent-1', deviceId: 'device-1', sessionId: 'session-1',
  streamId: 'display-1', streamType: 'desktop',
};

describe('workspace-free persistent publisher wake', () => {
  const environmentKeys = [
    'AGLIT_API_SDK_IPC_CONFIG_PATH', 'AGLIT_REMOTE_ACCESS_DEVICE_ID',
    'AGLIT_MANAGED_DEVICE_ID', 'AGLIT_MANAGED_WORKSPACE_IDS',
  ] as const;
  let directory: string;
  let previous: Record<string, string | undefined>;

  beforeEach(() => {
    previous = Object.fromEntries(environmentKeys.map(key => [key, process.env[key]]));
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-publisher-auth-test-'));
    process.env.AGLIT_API_SDK_IPC_CONFIG_PATH = path.join(directory, 'sdk.json');
    fs.writeFileSync(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH, JSON.stringify({ token: 'fixture-secret' }));
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'device-1';
    delete process.env.AGLIT_MANAGED_DEVICE_ID;
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'unrelated-workspace';
  });
  afterEach(() => {
    for (const key of environmentKeys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  async function wake(body: unknown, authorization?: string) {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    const orchestrate = jest.fn().mockResolvedValue(undefined);
    supervisor.options = {
      persistentPublisherLifecycle: { orchestrate, getStatus: () => ({ ready: false }) },
    };
    const incoming = Readable.from([JSON.stringify(body)]) as any;
    incoming.method = 'POST';
    incoming.url = '/__aglit/deploy/publisher/orchestrate';
    incoming.headers = {
      host: 'localhost',
      ...(authorization ? { 'x-aglit-sdk-authorization': authorization } : {}),
    };
    const response = { setHeader: jest.fn(), end: jest.fn() } as any;
    await supervisor.handleRequest(incoming, response);
    return { status: response.statusCode, result: JSON.parse(response.end.mock.calls[0][0]), orchestrate };
  }

  it('accepts an authenticated wake without workspace scope and forwards the source', async () => {
    const result = await wake(request, 'fixture-secret');
    expect(result.status).toBe(202);
    expect(result.orchestrate).toHaveBeenCalledWith(request);
    expect(result.result.accepted).toBe(true);
  });

  it('normalizes the primary display alias before forwarding', async () => {
    const result = await wake({ ...request, streamId: 'desktop' }, 'fixture-secret');
    expect(result.status).toBe(202);
    expect(result.orchestrate).toHaveBeenCalledWith({ ...request, displayId: 1 });
  });

  it.each([undefined, 'wrong-secret'])('denies invalid SDK credentials before publisher effects', async credential => {
    const result = await wake(request, credential);
    expect(result.status).toBe(401);
    expect(result.orchestrate).not.toHaveBeenCalled();
  });

  it('denies missing configured credentials', async () => {
    fs.unlinkSync(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH!);
    const result = await wake(request, 'fixture-secret');
    expect(result.status).toBe(401);
    expect(result.orchestrate).not.toHaveBeenCalled();
  });

  it('rejects another managed device before publisher effects', async () => {
    const result = await wake({ ...request, deviceId: 'device-2' }, 'fixture-secret');
    expect(result.status).toBe(409);
    expect(result.result.error).toBe('publisher_device_scope_mismatch');
    expect(result.orchestrate).not.toHaveBeenCalled();
  });

  it.each([
    { ...request, workspaceId: 'workspace-1' },
    { ...request, unexpected: true },
    { ...request, forceRestart: 'true' },
    { ...request, displayId: 1.5 },
  ])('rejects removed or malformed fields before publisher effects', async body => {
    const result = await wake(body, 'fixture-secret');
    expect(result.status).toBe(400);
    expect(result.orchestrate).not.toHaveBeenCalled();
  });
});
