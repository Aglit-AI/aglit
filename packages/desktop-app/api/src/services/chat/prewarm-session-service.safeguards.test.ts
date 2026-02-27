/// <reference types="jest" />

import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return {
    ...actual,
    randomUUID: jest.fn(),
  };
});

jest.mock('tsyringe', () => {
  const actual = jest.requireActual<typeof import('tsyringe')>('tsyringe');
  return {
    ...actual,
    container: {
      ...actual.container,
      resolve: jest.fn(),
    },
  };
});

jest.mock('./chat-orchestrator-service', () => ({
  getActiveProviderInvocations: jest.fn(() => []),
  invokeSession: jest.fn(),
}));

jest.mock('./prewarm-awaiting-message', () => ({
  waitForPrewarmAwaitingMessage: jest.fn(),
}));

jest.mock('../agent/agent-management-service', () => ({
  AgentManagementService: class AgentManagementService {},
}));

jest.mock('../system-settings-service', () => ({
  SystemSettingsService: class SystemSettingsService {},
}));

jest.mock('../core/warm-session-manager', () => ({
  WarmSessionManager: class WarmSessionManager {},
}));

jest.mock('../core/desktop-automation-service', () => ({
  DesktopService: class DesktopService {},
}));

jest.mock('../vision/screen-vision-service', () => ({
  ScreenVisionService: class ScreenVisionService {},
}));

jest.mock('./pending-user-message-service', () => ({
  PendingUserMessageService: class PendingUserMessageService {},
}));

import * as crypto from 'crypto';
import { container } from 'tsyringe';

import { createPrewarmSession, getKnownAwaitingSessions } from './prewarm-session-service';
import { getActiveProviderInvocations, invokeSession } from './chat-orchestrator-service';
import { waitForPrewarmAwaitingMessage } from './prewarm-awaiting-message';

const randomUUIDMock = crypto.randomUUID as jest.MockedFunction<typeof crypto.randomUUID>;
const resolveMock = (container as unknown as { resolve: jest.Mock }).resolve;
const invokeSessionMock = invokeSession as jest.MockedFunction<typeof invokeSession>;
const getActiveProviderInvocationsMock = getActiveProviderInvocations as jest.MockedFunction<
  typeof getActiveProviderInvocations
>;
const waitForAwaitingMock = waitForPrewarmAwaitingMessage as jest.MockedFunction<
  typeof waitForPrewarmAwaitingMessage
>;

type TestAgent = {
  id: string;
  prewarmOnStartup: boolean;
  disabled?: boolean;
  providerSettings?: { chatProvider?: string; chatModel?: string | null };
  toolIds?: string[];
  version?: number;
};

type TestHarness = {
  root: string;
  storageManager: {
    getFullFilePath: (
      segments: string[],
      options?: {
        ensureParent?: boolean;
      }
    ) => string;
  };
  agentManagementService: {
    getAgent: jest.Mock<Promise<TestAgent | null>, [string]>;
  };
  pendingUserMessageService: {
    hasWaiter: jest.Mock<boolean, [string]>;
    ensureWaiter: jest.Mock<void, [string, number]>;
    cancelWaiters: jest.Mock<void, [string]>;
  };
  setNow: (ms: number) => void;
  advanceNow: (ms: number) => void;
};

const AGENT_ID = 'agent-prewarm-test';
const PREWARM_GLOBAL_KEY = '__aglit_prewarm_session_hmr_state__';

const buildHarness = async (): Promise<TestHarness> => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-prewarm-safeguards-'));
  const sessionsRoot = path.join(root, 'agents', AGENT_ID, 'sessions');

  const storageManager = {
    getFullFilePath: (
      segments: string[],
      options?: {
        ensureParent?: boolean;
      }
    ): string => {
      const fullPath = path.join(root, ...segments);
      if (options?.ensureParent) {
        void fs.mkdir(path.dirname(fullPath), { recursive: true });
      }
      return fullPath;
    },
  };

  const agent: TestAgent = {
    id: AGENT_ID,
    prewarmOnStartup: true,
    providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-7-sonnet' },
    toolIds: [],
    version: 1,
  };

  const agentManagementService = {
    getAgent: jest.fn<Promise<TestAgent | null>, [string]>().mockResolvedValue(agent),
  };

  const pendingUserMessageService = {
    hasWaiter: jest.fn<boolean, [string]>().mockReturnValue(false),
    ensureWaiter: jest.fn<void, [string, number]>(),
    cancelWaiters: jest.fn<void, [string]>(),
  };

  const systemSettingsService = {
    getSettings: jest.fn().mockResolvedValue(null),
    isProactiveAgentModeEnabled: jest.fn().mockResolvedValue(false),
  };

  const warmSessionManager = {};

  resolveMock.mockImplementation((token: unknown) => {
    if (token === 'FileStorageManager') {
      return storageManager;
    }
    if (
      typeof token === 'function' &&
      (token as { name?: string }).name === 'SystemSettingsService'
    ) {
      return systemSettingsService;
    }
    if (typeof token === 'function' && (token as { name?: string }).name === 'WarmSessionManager') {
      return warmSessionManager;
    }
    if (
      typeof token === 'function' &&
      (token as { name?: string }).name === 'PendingUserMessageService'
    ) {
      return pendingUserMessageService;
    }
    if (
      typeof token === 'function' &&
      (token as { name?: string }).name === 'AgentManagementService'
    ) {
      return {
        getAgent: jest.fn().mockResolvedValue({
          id: AGENT_ID,
          providerSettings: {},
          version: 1,
        }),
      };
    }
    throw new Error(
      `Unexpected container.resolve token in test: ${String((token as any)?.name ?? token)}`
    );
  });

  let now = Date.now();
  jest.spyOn(Date, 'now').mockImplementation(() => now);

  return {
    root,
    storageManager,
    agentManagementService,
    pendingUserMessageService,
    setNow: (ms: number) => {
      now = ms;
    },
    advanceNow: (ms: number) => {
      now += ms;
    },
  };
};

const writeIpcFailureDebugLog = async (root: string, sessionId: string): Promise<void> => {
  const debugDir = path.join(root, 'agents', AGENT_ID, 'sessions', sessionId, '.claude-debug');
  await fs.mkdir(debugDir, { recursive: true });
  await fs.writeFile(
    path.join(debugDir, `${sessionId}.log`),
    'Error: Local SDK IPC connection closed while invoking MCP server',
    'utf-8'
  );
};

describe('createPrewarmSession safeguards', () => {
  beforeEach(() => {
    randomUUIDMock.mockReset();
    resolveMock.mockReset();
    invokeSessionMock.mockReset();
    getActiveProviderInvocationsMock.mockReset();
    getActiveProviderInvocationsMock.mockReturnValue([]);
    waitForAwaitingMock.mockReset();
    const state = (globalThis as Record<string, any>)[PREWARM_GLOBAL_KEY];
    if (state) {
      state.inflight?.clear?.();
      state.backoff?.clear?.();
      state.ensurePoolInflight?.clear?.();
      state.knownAwaitingByAgent?.clear?.();
      state.lastCreatedAtByAgent?.clear?.();
      state.invocationAttemptsByAgent?.clear?.();
      state.ipcFailureStateByAgent?.clear?.();
    }
  });

  afterEach(async () => {
    jest.restoreAllMocks();
  });

  it('blocks after background invocation budget is exhausted', async () => {
    const harness = await buildHarness();

    randomUUIDMock
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000001')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000002')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000003')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000004')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000005');

    invokeSessionMock.mockResolvedValue(true);
    waitForAwaitingMock.mockResolvedValue({ status: 'claimed' } as any);

    for (let i = 0; i < 4; i += 1) {
      const created = await createPrewarmSession({
        agentManagementService: harness.agentManagementService as any,
        storageManager: harness.storageManager as any,
        agentId: AGENT_ID,
      });
      expect(created).toBeNull();
    }

    const fifth = await createPrewarmSession({
      agentManagementService: harness.agentManagementService as any,
      storageManager: harness.storageManager as any,
      agentId: AGENT_ID,
    });

    expect(fifth).toBeNull();
    expect(harness.agentManagementService.getAgent).toHaveBeenCalledTimes(4);
    expect(invokeSessionMock).toHaveBeenCalledTimes(4);

    await fs.rm(harness.root, { recursive: true, force: true });
  });

  it('opens IPC circuit breaker after consecutive IPC failures', async () => {
    const harness = await buildHarness();

    randomUUIDMock
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000011')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000012')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000013');

    invokeSessionMock.mockImplementation(async ({ sessionId }) => {
      await writeIpcFailureDebugLog(harness.root, sessionId);
      return true;
    });
    waitForAwaitingMock.mockResolvedValue({ status: 'timeout', lastParsed: {} } as any);

    const first = await createPrewarmSession({
      agentManagementService: harness.agentManagementService as any,
      storageManager: harness.storageManager as any,
      agentId: AGENT_ID,
    });
    expect(first).toBeNull();

    harness.advanceNow(301_000);

    const second = await createPrewarmSession({
      agentManagementService: harness.agentManagementService as any,
      storageManager: harness.storageManager as any,
      agentId: AGENT_ID,
    });
    expect(second).toBeNull();

    const blockedByCircuit = await createPrewarmSession({
      agentManagementService: harness.agentManagementService as any,
      storageManager: harness.storageManager as any,
      agentId: AGENT_ID,
    });

    expect(blockedByCircuit).toBeNull();
    expect(harness.agentManagementService.getAgent).toHaveBeenCalledTimes(2);
    expect(invokeSessionMock).toHaveBeenCalledTimes(2);

    await fs.rm(harness.root, { recursive: true, force: true });
  });

  it('keeps happy path and resets IPC failure streak after a successful prewarm', async () => {
    const harness = await buildHarness();

    randomUUIDMock
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000021')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000022')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000023')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000024');

    invokeSessionMock.mockImplementation(async ({ sessionId }) => {
      await writeIpcFailureDebugLog(harness.root, sessionId);
      return true;
    });

    waitForAwaitingMock
      .mockResolvedValueOnce({ status: 'timeout', lastParsed: {} } as any)
      .mockResolvedValueOnce({ status: 'ready' } as any)
      .mockResolvedValueOnce({ status: 'timeout', lastParsed: {} } as any)
      .mockResolvedValueOnce({ status: 'ready' } as any);

    const failOne = await createPrewarmSession({
      agentManagementService: harness.agentManagementService as any,
      storageManager: harness.storageManager as any,
      agentId: AGENT_ID,
    });
    expect(failOne).toBeNull();

    harness.advanceNow(301_000);

    const success = await createPrewarmSession({
      agentManagementService: harness.agentManagementService as any,
      storageManager: harness.storageManager as any,
      agentId: AGENT_ID,
    });
    expect(success).toBe('00000000-0000-4000-8000-000000000022');
    expect(getKnownAwaitingSessions(AGENT_ID)).toContain('00000000-0000-4000-8000-000000000022');

    harness.advanceNow(3_000);

    const failAfterSuccess = await createPrewarmSession({
      agentManagementService: harness.agentManagementService as any,
      storageManager: harness.storageManager as any,
      agentId: AGENT_ID,
    });
    expect(failAfterSuccess).toBeNull();

    harness.advanceNow(301_000);

    const secondSuccessAfterFailure = await createPrewarmSession({
      agentManagementService: harness.agentManagementService as any,
      storageManager: harness.storageManager as any,
      agentId: AGENT_ID,
    });

    expect(secondSuccessAfterFailure).toBe('00000000-0000-4000-8000-000000000024');
    expect(harness.agentManagementService.getAgent).toHaveBeenCalledTimes(4);
    expect(invokeSessionMock).toHaveBeenCalledTimes(4);

    await fs.rm(harness.root, { recursive: true, force: true });
  });

  it('defers refill when same provider has active user traffic even with empty pool', async () => {
    const harness = await buildHarness();
    const { ensurePrewarmPoolForAgent } = await import('./prewarm-session-service');

    getActiveProviderInvocationsMock.mockReturnValue([
      {
        sessionId: 'active-user-session',
        streamId: 'active-user-stream',
        agentId: AGENT_ID,
        provider: 'claude',
        status: 'active',
        prewarm: false,
      } as any,
    ]);

    randomUUIDMock.mockReturnValueOnce('00000000-0000-4000-8000-000000000031');
    invokeSessionMock.mockResolvedValue(true);
    waitForAwaitingMock.mockResolvedValue({ status: 'ready' } as any);

    await ensurePrewarmPoolForAgent({
      agentManagementService: harness.agentManagementService as any,
      storageManager: harness.storageManager as any,
      agentId: AGENT_ID,
      minCount: 1,
      providerOverride: 'claude',
    });

    expect(harness.agentManagementService.getAgent).not.toHaveBeenCalled();
    expect(invokeSessionMock).not.toHaveBeenCalled();

    await fs.rm(harness.root, { recursive: true, force: true });
  });
});
