const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');

if (!(global as any).ReadableStream) {
  (global as any).ReadableStream = ReadableStream;
}
if (!(global as any).MessagePort) {
  (global as any).MessagePort = MessagePort;
}
if (!(global as any).MessageChannel) {
  (global as any).MessageChannel = MessageChannel;
}

import { PodmanContainerBackend } from './container-service';

describe('PodmanContainerBackend idle container eviction', () => {
  const originalIdleTimeout = process.env.AGLIT_CONTAINER_IDLE_TIMEOUT_MS;

  const createBackend = () =>
    new PodmanContainerBackend({
      openTerminalWindow: jest.fn().mockResolvedValue(undefined),
    } as any);

  const createRecord = (overrides?: Partial<any>) => ({
    agentId: 'agent-test',
    agentVersion: 'v1',
    agentVersionKey: 'v1',
    containerId: 'agent-test-v1-container-a',
    runtime: 'podman',
    createdAt: new Date(),
    configVersion: 'v1',
    hostSessionsRoot: '/tmp/sessions',
    hostWorkspaceRoot: '/tmp/workspace',
    containerWorkspaceRoot: '/workspace',
    containerSessionRoot: '/session',
    sessionUsers: new Map(),
    referenceCount: 1,
    securitySignature: '{"networkAccess":"proxy","portMappings":[]}',
    ...overrides,
  });

  beforeEach(() => {
    process.env.AGLIT_CONTAINER_IDLE_TIMEOUT_MS = '25';
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    if (originalIdleTimeout === undefined) {
      delete process.env.AGLIT_CONTAINER_IDLE_TIMEOUT_MS;
    } else {
      process.env.AGLIT_CONTAINER_IDLE_TIMEOUT_MS = originalIdleTimeout;
    }
  });

  it('destroys idle containers after timeout when reference count reaches zero', async () => {
    const backend = createBackend();
    const destroySpy = jest.spyOn(backend, 'destroyAgentContainer').mockResolvedValue();
    const agentKey = 'agent-test::v1';
    const record = createRecord();
    (backend as any).agentContainers.set(agentKey, record);

    await backend.releaseAgentContainer('agent-test', 'v1');
    jest.advanceTimersByTime(26);

    expect(destroySpy).toHaveBeenCalledWith('agent-test', 'v1');
  });

  it('cancels idle destroy when the container is retained again before timeout', async () => {
    const backend = createBackend();
    const destroySpy = jest.spyOn(backend, 'destroyAgentContainer').mockResolvedValue();
    const agentKey = 'agent-test::v1';
    const record = createRecord();
    (backend as any).agentContainers.set(agentKey, record);

    await backend.releaseAgentContainer('agent-test', 'v1');
    backend.retainAgentContainer('agent-test', 'v1');
    jest.advanceTimersByTime(26);

    expect(destroySpy).not.toHaveBeenCalled();
  });

  it('skips idle destroy when a different container replaces the same agent key', async () => {
    const backend = createBackend();
    const destroySpy = jest.spyOn(backend, 'destroyAgentContainer').mockResolvedValue();
    const agentKey = 'agent-test::v1';
    const initial = createRecord();
    (backend as any).agentContainers.set(agentKey, initial);

    await backend.releaseAgentContainer('agent-test', 'v1');
    (backend as any).agentContainers.set(
      agentKey,
      createRecord({
        containerId: 'agent-test-v1-container-b',
        referenceCount: 0,
      })
    );
    jest.advanceTimersByTime(26);

    expect(destroySpy).not.toHaveBeenCalled();
  });
});
