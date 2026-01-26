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

import { initializeAgentSession } from './session-init-service';
import { getActiveProviderInvocations } from './chat-orchestrator-service';

jest.mock('./prewarm-session-service', () => ({
  ensurePrewarmPoolForAgent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('./chat-orchestrator-service', () => ({
  getActiveProviderInvocations: jest.fn(() => []),
}));

const getActiveProviderInvocationsMock = getActiveProviderInvocations as jest.MockedFunction<
  typeof getActiveProviderInvocations
>;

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
    getActiveProviderInvocationsMock.mockReset();
    getActiveProviderInvocationsMock.mockReturnValue([]);
  });

  afterEach(async () => {
    await fsPromises.rm(root, { recursive: true, force: true });
  });

  it('uses a ready prewarmed session when a waiter is registered', async () => {
    const agentId = 'agent-prewarm-ready';
    const prewarmSessionId = 'prewarm-session-ready';
    const now = new Date().toISOString();

    await writeSessionConfig(root, agentId, prewarmSessionId, {
      hiddenUntilUserMessage: true,
      awaitingUserMessage: true,
      createdAt: now,
      updatedAt: now,
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-4o-mini' },
      providerSource: 'agent',
      agentVersion: 12,
    });

    const deps = {
      agentManagementService: {
        getAgent: jest.fn().mockResolvedValue({
          id: agentId,
          version: 7,
          providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-sonnet' },
        }),
      },
      storageManager: createStorageManager(root),
      warmSessionManager: { reserveWarmSession: jest.fn().mockResolvedValue(null) },
      systemSettingsService: { getSettings: jest.fn().mockResolvedValue(null) },
      pendingUserMessageService: {
        hasWaiter: jest.fn().mockImplementation((id: string) => id === prewarmSessionId),
      },
    };

    const result = await initializeAgentSession({ agentId, provider: 'claude' }, deps);

    expect(result.status).toBe(200);
    expect(result.body.sessionId).toBe(prewarmSessionId);
    expect(result.body.provider).toBe('codex');
    expect(result.body.model).toBe('gpt-4o-mini');
    expect(result.body.agentVersion).toBe(12);
  });

  it('waits for an in-flight prewarm to finalize when it becomes ready', async () => {
    const agentId = 'agent-prewarm-inflight';
    const prewarmSessionId = 'prewarm-session-inflight';
    const now = new Date().toISOString();

    await writeSessionConfig(root, agentId, prewarmSessionId, {
      hiddenUntilUserMessage: true,
      awaitingUserMessage: false,
      createdAt: now,
      updatedAt: now,
      providerSettings: { chatProvider: 'gemini', chatModel: 'gemini-1.5-pro' },
    });

    const pendingUserMessageService = {
      hasWaiter: jest.fn().mockReturnValue(false),
    };

    getActiveProviderInvocationsMock.mockReturnValue([{ sessionId: prewarmSessionId } as any]);

    const deps = {
      agentManagementService: {
        getAgent: jest.fn().mockResolvedValue({
          id: agentId,
          providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-sonnet' },
        }),
      },
      storageManager: createStorageManager(root),
      warmSessionManager: { reserveWarmSession: jest.fn().mockResolvedValue(null) },
      systemSettingsService: { getSettings: jest.fn().mockResolvedValue(null) },
      pendingUserMessageService,
    };

    const finalizePrewarm = async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
      pendingUserMessageService.hasWaiter.mockImplementation(
        (id: string) => id === prewarmSessionId
      );
      await writeSessionConfig(root, agentId, prewarmSessionId, {
        hiddenUntilUserMessage: true,
        awaitingUserMessage: true,
        createdAt: now,
        updatedAt: new Date().toISOString(),
        providerSettings: { chatProvider: 'gemini', chatModel: 'gemini-1.5-pro' },
      });
    };

    const [result] = await Promise.all([
      initializeAgentSession({ agentId }, deps),
      finalizePrewarm(),
    ]);

    expect(result.status).toBe(200);
    expect(result.body.sessionId).toBe(prewarmSessionId);
    expect(result.body.provider).toBe('gemini');
    expect(result.body.model).toBe('gemini-1.5-pro');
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
      pendingUserMessageService: { hasWaiter: jest.fn().mockReturnValue(false) },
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
