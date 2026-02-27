/// <reference types="jest" />
/**
 * session-init-service.test.ts
 *
 * Unit tests for session initialization selection logic.
 */

import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';

const getActiveProviderInvocations = jest.fn(() => []);
jest.mock('./chat-orchestrator-service', () => ({
  getActiveProviderInvocations,
}));
jest.mock('./prewarm-session-service', () => ({
  ensurePrewarmPoolForAgent: jest.fn().mockResolvedValue(undefined),
  getKnownAwaitingSessions: jest.fn(() => []),
  clearKnownAwaiting: jest.fn(),
  isChatPrewarmDisabled: jest.fn(() => false),
}));
const prewarmSessionService =
  require('./prewarm-session-service') as typeof import('./prewarm-session-service');
const ensurePrewarmPoolForAgentMock =
  prewarmSessionService.ensurePrewarmPoolForAgent as jest.MockedFunction<
    typeof import('./prewarm-session-service').ensurePrewarmPoolForAgent
  >;

const { initializeAgentSession } =
  require('./session-init-service') as typeof import('./session-init-service');

type StorageManagerStub = {
  getFullFilePath: (
    segments: string[],
    options?: { ensureDirectory?: boolean; ensureParent?: boolean }
  ) => string;
};

const createStorageManager = (root: string): StorageManagerStub => ({
  getFullFilePath: (segments, options = {}) => {
    const sanitized = segments.filter(segment => segment && segment.trim().length > 0);
    const fullPath = path.join(root, ...sanitized);
    if (options.ensureDirectory) {
      fs.mkdirSync(fullPath, { recursive: true });
    } else if (sanitized.length > 0 && options.ensureParent !== false) {
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    }
    return fullPath;
  },
});

const createAgentLearningService = () => ({
  recordFinalizedSession: jest.fn().mockResolvedValue(undefined),
});

const writeSessionConfig = async (
  root: string,
  agentId: string,
  sessionId: string,
  config: Record<string, unknown>
): Promise<void> => {
  const sessionPath = path.join(root, 'agents', agentId, 'sessions', sessionId);
  await fsPromises.mkdir(sessionPath, { recursive: true });
  await fsPromises.writeFile(
    path.join(sessionPath, 'session-config.json'),
    JSON.stringify(config, null, 2),
    'utf-8'
  );
};

const readSessionConfig = async (
  root: string,
  agentId: string,
  sessionId: string
): Promise<Record<string, any>> => {
  const configPath = path.join(
    root,
    'agents',
    agentId,
    'sessions',
    sessionId,
    'session-config.json'
  );
  const raw = await fsPromises.readFile(configPath, 'utf-8');
  return JSON.parse(raw) as Record<string, any>;
};

describe('initializeAgentSession', () => {
  let root: string;

  beforeEach(async () => {
    root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-session-init-'));
    getActiveProviderInvocations.mockReturnValue([]);
    ensurePrewarmPoolForAgentMock.mockClear();
  });

  afterEach(async () => {
    await fsPromises.rm(root, { recursive: true, force: true });
  });

  it('uses a ready prewarmed session when a waiter is registered', async () => {
    const agentId = 'agent-prewarm-ready';
    const prewarmSessionId = 'prewarm-session-ready';
    const now = new Date('2000-01-01T00:00:00.000Z').toISOString();

    await writeSessionConfig(root, agentId, prewarmSessionId, {
      hiddenUntilUserMessage: true,
      awaitingUserMessage: true,
      createdAt: now,
      updatedAt: now,
      providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-sonnet' },
      providerSource: 'agent',
      agentVersion: 12,
    });

    const deps = {
      agentManagementService: {
        getAgent: jest.fn().mockResolvedValue({
          id: agentId,
          version: 12,
          providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-sonnet' },
        }),
      },
      storageManager: createStorageManager(root),
      warmSessionManager: { reserveWarmSession: jest.fn().mockResolvedValue(null) },
      systemSettingsService: { getSettings: jest.fn().mockResolvedValue(null) },
      pendingUserMessageService: {
        hasWaiter: jest.fn().mockImplementation((id: string) => id === prewarmSessionId),
        ensureWaiter: jest.fn(),
      },
      agentLearningService: createAgentLearningService(),
    };

    getActiveProviderInvocations.mockReturnValue([
      {
        streamId: 'stream-prewarm',
        agentId,
        sessionId: prewarmSessionId,
        startTime: Date.now(),
        status: 'active',
      },
    ]);

    const result = await initializeAgentSession({ agentId, provider: 'claude' }, deps);

    expect(result.status).toBe(200);
    expect(result.body.sessionId).toBe(prewarmSessionId);
    expect(result.body.provider).toBe('claude');
    expect(result.body.model).toBe('claude-3-sonnet');
    expect(result.body.agentVersion).toBe(12);
    expect(ensurePrewarmPoolForAgentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId,
        urgent: true,
      })
    );
  });

  it('uses a ready prewarmed session even when no active invocation exists', async () => {
    const agentId = 'agent-prewarm-ready-no-active';
    const prewarmSessionId = 'prewarm-session-ready-no-active';
    const now = new Date('2000-01-01T00:00:00.000Z').toISOString();

    await writeSessionConfig(root, agentId, prewarmSessionId, {
      hiddenUntilUserMessage: true,
      awaitingUserMessage: true,
      createdAt: now,
      updatedAt: now,
      providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-sonnet' },
      providerSource: 'agent',
      agentVersion: 4,
    });

    const deps = {
      agentManagementService: {
        getAgent: jest.fn().mockResolvedValue({
          id: agentId,
          version: 4,
          providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-sonnet' },
        }),
      },
      storageManager: createStorageManager(root),
      warmSessionManager: { reserveWarmSession: jest.fn().mockResolvedValue(null) },
      systemSettingsService: { getSettings: jest.fn().mockResolvedValue(null) },
      pendingUserMessageService: {
        hasWaiter: jest.fn().mockReturnValue(false),
        ensureWaiter: jest.fn(),
      },
      agentLearningService: createAgentLearningService(),
    };

    getActiveProviderInvocations.mockReturnValue([]);

    const result = await initializeAgentSession({ agentId, provider: 'claude' }, deps);

    expect(result.status).toBe(200);
    expect(result.body.sessionId).toBe(prewarmSessionId);
    expect(result.body.prewarmed).toBe(true);
  });

  it('ignores prewarmed sessions created for an older agent version', async () => {
    const agentId = 'agent-prewarm-version-mismatch';
    const prewarmSessionId = 'prewarm-session-old-version';
    const now = new Date('2000-01-01T00:00:00.000Z').toISOString();

    await writeSessionConfig(root, agentId, prewarmSessionId, {
      hiddenUntilUserMessage: true,
      awaitingUserMessage: true,
      createdAt: now,
      updatedAt: now,
      providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-sonnet' },
      providerSource: 'agent',
      agentVersion: 11,
    });

    const deps = {
      agentManagementService: {
        getAgent: jest.fn().mockResolvedValue({
          id: agentId,
          version: 12,
          providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-sonnet' },
          toolIds: ['p1_system'],
        }),
      },
      storageManager: createStorageManager(root),
      warmSessionManager: { reserveWarmSession: jest.fn().mockResolvedValue(null) },
      systemSettingsService: { getSettings: jest.fn().mockResolvedValue(null) },
      pendingUserMessageService: {
        hasWaiter: jest.fn().mockImplementation((id: string) => id === prewarmSessionId),
        ensureWaiter: jest.fn(),
      },
      agentLearningService: createAgentLearningService(),
    };

    getActiveProviderInvocations.mockReturnValue([
      {
        streamId: 'stream-prewarm-version-mismatch',
        agentId,
        sessionId: prewarmSessionId,
        startTime: Date.now(),
        status: 'active',
      },
    ]);

    const result = await initializeAgentSession({ agentId, provider: 'claude' }, deps);

    expect(result.status).toBe(200);
    expect(result.body.sessionId).not.toBe(prewarmSessionId);
    expect(result.body.prewarmed).toBeUndefined();
  });

  it('uses an in-flight prewarm even without an existing waiter', async () => {
    const agentId = 'agent-prewarm-inflight';
    const prewarmSessionId = 'prewarm-session-inflight';
    const now = new Date('2000-01-01T00:00:00.000Z').toISOString();

    await writeSessionConfig(root, agentId, prewarmSessionId, {
      hiddenUntilUserMessage: true,
      awaitingUserMessage: false,
      createdAt: now,
      updatedAt: now,
      providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-sonnet' },
    });

    const deps = {
      agentManagementService: {
        getAgent: jest.fn().mockResolvedValue({
          id: agentId,
          providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-sonnet' },
          toolIds: ['p1_system'],
        }),
      },
      storageManager: createStorageManager(root),
      warmSessionManager: { reserveWarmSession: jest.fn().mockResolvedValue(null) },
      systemSettingsService: { getSettings: jest.fn().mockResolvedValue(null) },
      pendingUserMessageService: {
        hasWaiter: jest.fn().mockReturnValue(false),
        ensureWaiter: jest.fn(),
      },
      agentLearningService: createAgentLearningService(),
    };

    getActiveProviderInvocations.mockReturnValue([
      {
        streamId: 'stream-prewarm-inflight',
        agentId,
        sessionId: prewarmSessionId,
        startTime: Date.now(),
        status: 'active',
      },
    ]);

    const result = await initializeAgentSession({ agentId }, deps);

    expect(result.status).toBe(200);
    expect(result.body.sessionId).toBe(prewarmSessionId);
    expect(result.body.prewarmed).toBe(true);
    expect(deps.pendingUserMessageService.ensureWaiter).toHaveBeenCalled();
  });

  it('ignores a stale prewarm when no waiter or active invocation exists', async () => {
    const agentId = 'agent-prewarm-stale';
    const prewarmSessionId = 'prewarm-session-stale';
    const now = new Date('2000-01-01T00:00:00.000Z').toISOString();

    await writeSessionConfig(root, agentId, prewarmSessionId, {
      hiddenUntilUserMessage: true,
      awaitingUserMessage: false,
      createdAt: now,
      updatedAt: now,
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-4o-mini' },
      providerSource: 'agent',
    });

    const deps = {
      agentManagementService: {
        getAgent: jest.fn().mockResolvedValue({
          id: agentId,
          providerSettings: { chatProvider: 'codex', chatModel: 'gpt-4o-mini' },
        }),
      },
      storageManager: createStorageManager(root),
      warmSessionManager: { reserveWarmSession: jest.fn().mockResolvedValue(null) },
      systemSettingsService: { getSettings: jest.fn().mockResolvedValue(null) },
      pendingUserMessageService: {
        hasWaiter: jest.fn().mockReturnValue(false),
        ensureWaiter: jest.fn(),
      },
      agentLearningService: createAgentLearningService(),
    };

    getActiveProviderInvocations.mockReturnValue([]);

    const result = await initializeAgentSession({ agentId }, deps);

    expect(result.status).toBe(200);
    expect(result.body.sessionId).not.toBe(prewarmSessionId);
    expect(result.body.prewarmed).toBeUndefined();

    const sessionConfig = await readSessionConfig(root, agentId, prewarmSessionId);
    expect(sessionConfig.prewarmClaimedAt).toBeUndefined();
  });

  it('creates a new session when no usable prewarm is available', async () => {
    const agentId = 'agent-new-session';
    const prewarmSessionId = 'prewarm-session-unusable';
    const now = new Date().toISOString();

    await writeSessionConfig(root, agentId, prewarmSessionId, {
      hiddenUntilUserMessage: true,
      awaitingUserMessage: true,
      createdAt: now,
      updatedAt: now,
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-4o-mini' },
    });

    const deps = {
      agentManagementService: {
        getAgent: jest.fn().mockResolvedValue({
          id: agentId,
          toolIds: ['p1_system'],
        }),
      },
      storageManager: createStorageManager(root),
      warmSessionManager: { reserveWarmSession: jest.fn().mockResolvedValue(null) },
      systemSettingsService: { getSettings: jest.fn().mockResolvedValue(null) },
      pendingUserMessageService: {
        hasWaiter: jest.fn().mockReturnValue(false),
        ensureWaiter: jest.fn(),
      },
      agentLearningService: createAgentLearningService(),
    };

    const result = await initializeAgentSession(
      { agentId, provider: 'openai', context: '  hello  ' },
      deps
    );

    expect(result.status).toBe(200);
    expect(result.body.sessionId).toBeDefined();
    expect(result.body.sessionId).not.toBe(prewarmSessionId);

    const createdSessionId = result.body.sessionId as string;
    const sessionConfig = await readSessionConfig(root, agentId, createdSessionId);

    expect(sessionConfig.context).toBe('hello');
    expect(sessionConfig.providerSettings?.chatProvider).toBe('codex');
    expect(sessionConfig.providerSettings?.visionProvider).toBe('codex');

    const conversationPath = path.join(
      root,
      'agents',
      agentId,
      'sessions',
      createdSessionId,
      'conversation.jsonl'
    );
    expect(fs.existsSync(conversationPath)).toBe(true);
  });
});
