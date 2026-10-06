/// <reference types="jest" />

import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ALWAYS_ENABLED_TOOL_IDS, DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';

import * as sessionConfigUtils from './session-config-utils';

import { initializeAgentSession } from './session-init-service';
import { resolveSessionPath } from './session-path-resolver';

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

const readSessionAgentSnapshot = async (
  root: string,
  agentId: string,
  sessionId: string
): Promise<Record<string, any>> => {
  const agentPath = path.join(root, 'agents', agentId, 'sessions', sessionId, 'agent.json');
  const raw = await fsPromises.readFile(agentPath, 'utf-8');
  return JSON.parse(raw) as Record<string, any>;
};

const writeSessionConfig = async (
  root: string,
  agentId: string,
  sessionId: string,
  sessionConfig: Record<string, any>
): Promise<void> => {
  const sessionDir = path.join(root, 'agents', agentId, 'sessions', sessionId);
  await fsPromises.mkdir(sessionDir, { recursive: true });
  await fsPromises.writeFile(
    path.join(sessionDir, 'session-config.json'),
    JSON.stringify({ agentId, ...sessionConfig }, null, 2),
    'utf-8'
  );
};

describe('initializeAgentSession', () => {
  let root: string;

  beforeEach(async () => {
    root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-session-init-'));
  });

  afterEach(async () => {
    await fsPromises.rm(root, { recursive: true, force: true });
  });

  const createDeps = (overrides?: {
    getAgent?: jest.Mock;
    getSettings?: jest.Mock;
    reserveWarmSession?: jest.Mock;
    listProfiles?: jest.Mock;
    ensureTaskForChatSession?: jest.Mock;
  }) => ({
    agentManagementService: {
      getAgent:
        overrides?.getAgent ??
        jest.fn().mockResolvedValue({
          id: 'agent-1',
          version: 3,
          toolIds: ['custom_tool_1'],
          providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-7-sonnet' },
        }),
    },
    storageManager: createStorageManager(root),
    warmSessionManager: {
      reserveWarmSession: overrides?.reserveWarmSession ?? jest.fn().mockResolvedValue(null),
    },
    systemSettingsService: {
      getSettings:
        overrides?.getSettings ??
        jest.fn().mockResolvedValue({
          providerSettings: { chatProvider: 'gemini', chatModel: 'gemini-2.5-pro' },
        }),
    },
    pendingUserMessageService: {
      hasWaiter: jest.fn().mockReturnValue(false),
      ensureWaiter: jest.fn(),
    },
    agentLearningService: {
      recordFinalizedSession: jest.fn().mockResolvedValue(undefined),
    },
    terminalProfileService: {
      listProfiles:
        overrides?.listProfiles ??
        jest.fn().mockResolvedValue([
          { id: 'terminal-profile-session-sandboxed', isActive: true },
          { id: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX, isActive: false },
        ]),
    },
    taskService: {
      ensureTaskForChatSession: overrides?.ensureTaskForChatSession ?? jest.fn(),
    },
  });

  it('rejects non-string context', async () => {
    const deps = createDeps();

    const result = await initializeAgentSession(
      {
        agentId: 'agent-1',
        context: 123 as unknown as string,
      },
      deps as any
    );

    expect(result.status).toBe(400);
    expect(result.body.error).toBe('context must be a string');
  });

  it('returns 400 when no provider is configured anywhere', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({ id: 'agent-1', providerSettings: {} }),
      getSettings: jest.fn().mockResolvedValue({ providerSettings: {} }),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-1',
      },
      deps as any
    );

    expect(result.status).toBe(400);
    expect(result.body.error).toContain('No provider configured');
  });

  it('uses a reserved warm session when available', async () => {
    const reserveWarmSession = jest.fn().mockResolvedValue({
      sessionId: 'warm-session-1',
      lastProvider: 'gemini',
      lastModel: 'gemini-2.5-flash',
      agentVersion: 9,
    });
    const deps = createDeps({ reserveWarmSession });
    await writeSessionConfig(root, 'agent-1', 'warm-session-1', {});

    const result = await initializeAgentSession(
      {
        agentId: 'agent-1',
        provider: 'google',
        model: 'gemini-2.5-flash',
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body).toEqual(
      expect.objectContaining({
        success: true,
        sessionId: 'warm-session-1',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        agentVersion: 9,
      })
    );

    expect(reserveWarmSession).toHaveBeenCalledWith(
      'agent-1',
      'gemini',
      'gemini-2.5-flash',
      'session',
      3,
      null
    );
  });

  it('falls back to a durable cold session when warm reservation persistence fails', async () => {
    const reserveWarmSession = jest
      .fn()
      .mockRejectedValue(new Error('reserved session config write failed'));
    const deps = createDeps({ reserveWarmSession });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-1',
        provider: 'anthropic',
        model: 'claude-3-7-sonnet',
        userInitiated: true,
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.success).toBe(true);
    expect(result.body.sessionId).not.toBe('warm-session-without-config');
    const sessionId = String(result.body.sessionId);
    const sessionConfig = await readSessionConfig(root, 'agent-1', sessionId);
    expect(sessionConfig).toMatchObject({
      agentId: 'agent-1',
      hiddenUntilUserMessage: true,
      userInitiated: true,
    });
  });

  it('creates a cold session and writes normalized config when warm reservation misses', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-xyz',
        version: 11,
        toolIds: ['custom_tool_1', 'custom_tool_2'],
        providerSettings: {},
      }),
      getSettings: jest.fn().mockResolvedValue({ providerSettings: {} }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-xyz',
        provider: 'openai',
        model: 'gpt-5-mini',
        context: '  write an email  ',
        userInitiated: true,
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.success).toBe(true);
    expect(result.body.provider).toBe('codex');
    expect(result.body.model).toBe('gpt-5.6-sol');

    const sessionConfig = await readSessionConfig(root, 'agent-xyz', result.body.sessionId);
    expect(sessionConfig.providerSettings.chatProvider).toBe('codex');
    expect(sessionConfig.providerSettings.chatModel).toBe('gpt-5.6-sol');
    expect(sessionConfig.providerSource).toBe('session');
    expect(sessionConfig.context).toBe('write an email');
    expect(sessionConfig.userInitiated).toBe(true);
    expect(sessionConfig.hiddenUntilUserMessage).toBe(true);
    expect(sessionConfig.taskId).toBeUndefined();
    expect(result.body.task).toBeUndefined();
    expect(deps.taskService.ensureTaskForChatSession).not.toHaveBeenCalled();
    expect(sessionConfig.agentFilePath).toBe(
      path.join(root, 'agents', 'agent-xyz', 'sessions', result.body.sessionId, 'agent.json')
    );

    expect(sessionConfig.toolIds).toEqual(
      expect.arrayContaining(['custom_tool_1', 'custom_tool_2', ...ALWAYS_ENABLED_TOOL_IDS])
    );

    const agentSnapshot = await readSessionAgentSnapshot(root, 'agent-xyz', result.body.sessionId);
    expect(agentSnapshot.id).toBe('agent-xyz');
    expect(agentSnapshot.version).toBe(11);
  });

  it('creates a new UUID directly in the agent-owned session directory', async () => {
    const baseStorageManager = createStorageManager(root);
    const getFullFilePath = jest.fn(baseStorageManager.getFullFilePath);
    const deps = {
      ...createDeps({ reserveWarmSession: jest.fn().mockResolvedValue(null) }),
      storageManager: { getFullFilePath },
    };

    const result = await initializeAgentSession(
      {
        agentId: 'agent-1',
        provider: 'openai',
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.success).toBe(true);
    expect(getFullFilePath).toHaveBeenCalledWith(
      ['agents', 'agent-1', 'sessions', result.body.sessionId],
      { ensureParent: true }
    );
    expect(fs.existsSync(path.join(root, 'sessions', result.body.sessionId))).toBe(false);
    expect(
      resolveSessionPath(deps.storageManager as any, {
        agentId: 'agent-1',
        sessionId: result.body.sessionId,
      })
    ).toBe(path.join(root, 'agents', 'agent-1', 'sessions', result.body.sessionId));
    expect(
      resolveSessionPath(deps.storageManager as any, { sessionId: result.body.sessionId })
    ).toBe(path.join(root, 'agents', 'agent-1', 'sessions', result.body.sessionId));
  });

  it('persists remoteLaunched on remotely initiated sessions', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-remote-launch',
        version: 3,
        toolIds: ['custom_tool_1'],
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-remote-launch',
        remotelyInitiated: true,
      },
      deps as any
    );

    expect(result.status).toBe(200);
    const sessionConfig = await readSessionConfig(
      root,
      'agent-remote-launch',
      result.body.sessionId
    );
    expect(sessionConfig.remotelyInitiated).toBe(true);
    expect(sessionConfig.remoteLaunched).toBe(true);
  });

  it('reuses the newest remote desktop backing session for workspace-scoped remote desktop init', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-remote-desktop',
        version: 6,
        toolIds: ['custom_tool_1'],
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    await writeSessionConfig(root, 'agent-remote-desktop', 'desktop-session-older', {
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.4' },
      workspaceId: 'workspace-123',
      context: 'remote-desktop',
      remotelyInitiated: true,
      createdAt: '2026-05-11T10:00:00.000Z',
      updatedAt: '2026-05-11T10:00:00.000Z',
    });
    await writeSessionConfig(root, 'agent-remote-desktop', 'desktop-session-newer', {
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      workspaceId: 'workspace-123',
      context: 'remote-desktop',
      remotelyInitiated: true,
      createdAt: '2026-05-12T10:00:00.000Z',
      updatedAt: '2026-05-12T10:00:00.000Z',
      taskId: 'legacy-manager-inbox-task',
    });
    await writeSessionConfig(root, 'agent-remote-desktop', 'ignored-non-desktop', {
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      workspaceId: 'workspace-123',
      context: 'write an email',
      remotelyInitiated: true,
      createdAt: '2026-05-12T12:00:00.000Z',
      updatedAt: '2026-05-12T12:00:00.000Z',
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-remote-desktop',
        workspaceId: 'workspace-123',
        context: 'remote-desktop',
        remotelyInitiated: true,
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.success).toBe(true);
    expect(result.body.sessionId).toBe('desktop-session-newer');
    expect(result.body.provider).toBe('codex');
    expect(result.body.model).toBe('gpt-5.5');
    const reusedConfig = await readSessionConfig(
      root,
      'agent-remote-desktop',
      'desktop-session-newer'
    );
    expect(reusedConfig.taskId).toBeUndefined();
  });

  it('refreshes stale tool snapshots before reusing a remote desktop backing session', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-remote-desktop-tools',
        version: 8,
        toolIds: ['custom_web_google_sheets', 'p1_passwords'],
        enableAutopilotByDefault: true,
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    await writeSessionConfig(root, 'agent-remote-desktop-tools', 'stale-desktop-session', {
      providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      workspaceId: 'workspace-tools',
      context: 'remote-desktop',
      remotelyInitiated: true,
      createdAt: '2026-05-12T10:00:00.000Z',
      updatedAt: '2026-05-12T10:00:00.000Z',
      toolIds: [],
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-remote-desktop-tools',
        workspaceId: 'workspace-tools',
        context: 'remote-desktop',
        remotelyInitiated: true,
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.sessionId).toBe('stale-desktop-session');

    const sessionConfig = await readSessionConfig(
      root,
      'agent-remote-desktop-tools',
      'stale-desktop-session'
    );
    expect(sessionConfig.toolIds).toEqual(
      expect.arrayContaining([
        'custom_web_google_sheets',
        'p1_passwords',
        ...ALWAYS_ENABLED_TOOL_IDS,
      ])
    );
    expect(sessionConfig.autoApproveTools).toBe(true);
  });

  it('creates a new session when remote desktop init has no reusable backing session', async () => {
    const reserveWarmSession = jest.fn().mockResolvedValue(null);
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-remote-desktop-cold',
        version: 7,
        toolIds: ['custom_tool_1'],
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession,
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-remote-desktop-cold',
        workspaceId: 'workspace-456',
        context: 'remote-desktop',
        remotelyInitiated: true,
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.success).toBe(true);
    expect(result.body.sessionId).toEqual(expect.any(String));
    expect(result.body.sessionId).not.toBe('desktop-session-newer');
    expect(reserveWarmSession).not.toHaveBeenCalled();

    const sessionConfig = await readSessionConfig(
      root,
      'agent-remote-desktop-cold',
      result.body.sessionId
    );
    expect(sessionConfig.workspaceId).toBe('workspace-456');
    expect(sessionConfig.context).toBe('remote-desktop');
    expect(sessionConfig.remotelyInitiated).toBe(true);
  });

  it('uses providerModelSettings when providerSettings is unset', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-provider-model-defaults',
        version: 4,
        toolIds: ['custom_tool_1'],
        providerSettings: {},
        providerModelSettings: {
          chatProvider: 'gemini',
          chatModel: 'gemini-2.5-pro',
        },
      }),
      getSettings: jest.fn().mockResolvedValue({
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-provider-model-defaults',
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.provider).toBe('gemini');
    expect(result.body.model).toBe('gemini-2.5-pro');

    const sessionConfig = await readSessionConfig(
      root,
      'agent-provider-model-defaults',
      result.body.sessionId
    );
    expect(sessionConfig.providerSettings.chatProvider).toBe('gemini');
    expect(sessionConfig.providerSettings.chatModel).toBe('gemini-2.5-pro');
    expect(sessionConfig.providerSource).toBe('agent');
  });

  it('persists the resolved agent start directory for repo-root sessions', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-start-dir',
        version: 7,
        toolIds: ['custom_tool_1'],
        startDirectory: '~/Projects/aglit-ai',
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-start-dir',
      },
      deps as any
    );

    expect(result.status).toBe(200);

    const sessionConfig = await readSessionConfig(root, 'agent-start-dir', result.body.sessionId);
    expect(sessionConfig.project).toBe(path.join(os.homedir(), 'Projects', 'aglit-ai'));
    expect(sessionConfig.workingDirectory).toBe(path.join(os.homedir(), 'Projects', 'aglit-ai'));
  });

  it('persists a Windows-style resolved start directory for Windows agents', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-win-start-dir',
        version: 5,
        toolIds: ['custom_tool_1'],
        startDirectory: 'C:\\Users\\tester\\Projects\\aglit-ai',
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-win-start-dir',
      },
      deps as any
    );

    expect(result.status).toBe(200);

    const sessionConfig = await readSessionConfig(
      root,
      'agent-win-start-dir',
      result.body.sessionId
    );
    expect(sessionConfig.project).toBe('C:\\Users\\tester\\Projects\\aglit-ai');
    expect(sessionConfig.workingDirectory).toBe('C:\\Users\\tester\\Projects\\aglit-ai');
  });

  it('persists explicit agent terminal profiles into session config', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-explicit-terminal',
        version: 2,
        toolIds: ['p1_terminal'],
        securityConfig: {
          terminalProfileId: 'agent-specific-sandbox',
        },
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-explicit-terminal',
      },
      deps as any
    );

    const sessionConfig = await readSessionConfig(
      root,
      'agent-explicit-terminal',
      result.body.sessionId
    );
    expect(sessionConfig.profiles).toEqual({
      terminalProfileId: 'agent-specific-sandbox',
    });
  });

  it('defaults autoApproveTools from the agent when the session request omits it', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-default-autopilot',
        version: 2,
        toolIds: ['custom_tool_1'],
        enableAutopilotByDefault: true,
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-default-autopilot',
      },
      deps as any
    );

    const sessionConfig = await readSessionConfig(
      root,
      'agent-default-autopilot',
      result.body.sessionId
    );
    expect(sessionConfig.autoApproveTools).toBe(true);
  });

  it('lets explicit session autoApproveTools override the agent default', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-autopilot-override',
        version: 2,
        toolIds: ['custom_tool_1'],
        enableAutopilotByDefault: true,
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-autopilot-override',
        autoApproveTools: false,
      },
      deps as any
    );

    const sessionConfig = await readSessionConfig(
      root,
      'agent-autopilot-override',
      result.body.sessionId
    );
    expect(sessionConfig.autoApproveTools).toBe(false);
  });

  it('persists no-sandbox terminal fallback for agents without explicit terminal security', async () => {
    const listProfiles = jest.fn().mockResolvedValue([
      { id: 'imported-sandbox', isActive: true },
      { id: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX, isActive: false },
    ]);
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-fallback-terminal',
        version: 4,
        toolIds: ['p1_terminal'],
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.5' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
      listProfiles,
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-fallback-terminal',
      },
      deps as any
    );

    const sessionConfig = await readSessionConfig(
      root,
      'agent-fallback-terminal',
      result.body.sessionId
    );
    expect(sessionConfig.profiles).toEqual({
      terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    });
    expect(listProfiles).toHaveBeenCalled();
  });

  it('falls back to agent provider/model when request omits both', async () => {
    const reserveWarmSession = jest.fn().mockResolvedValue(null);
    const deps = createDeps({ reserveWarmSession });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-1',
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.provider).toBe('claude');
    expect(result.body.model).toBe('claude-3-7-sonnet');

    expect(reserveWarmSession).toHaveBeenCalledWith(
      'agent-1',
      'claude',
      'claude-3-7-sonnet',
      'agent',
      3,
      null
    );
  });

  it('accepts ollama provider from request and persists session provider settings', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-ollama',
        version: 1,
        toolIds: [],
        providerSettings: {},
      }),
      getSettings: jest.fn().mockResolvedValue({ providerSettings: {} }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-ollama',
        provider: 'ollama',
        model: 'qwen3.5:9b',
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.provider).toBe('ollama');
    expect(result.body.model).toBe('qwen3.5:9b');

    const sessionConfig = await readSessionConfig(root, 'agent-ollama', result.body.sessionId);
    expect(sessionConfig.providerSettings.chatProvider).toBe('ollama');
    expect(sessionConfig.providerSettings.chatModel).toBe('qwen3.5:9b');
  });

  it('accepts aglit provider from system settings during session init', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-aglit',
        version: 1,
        toolIds: [],
        providerSettings: {},
      }),
      getSettings: jest.fn().mockResolvedValue({
        providerSettings: { chatProvider: 'aglit', chatModel: 'smart-auto' },
      }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-aglit',
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.provider).toBe('aglit');
    expect(result.body.model).toBe('smart-auto');

    const sessionConfig = await readSessionConfig(root, 'agent-aglit', result.body.sessionId);
    expect(sessionConfig.providerSettings.chatProvider).toBe('aglit');
    expect(sessionConfig.providerSettings.chatModel).toBe('smart-auto');
  });

  it('normalizes GitHub Copilot provider aliases during session init', async () => {
    const deps = createDeps({
      getAgent: jest.fn().mockResolvedValue({
        id: 'agent-copilot',
        version: 1,
        toolIds: [],
        providerSettings: {},
      }),
      getSettings: jest.fn().mockResolvedValue({ providerSettings: {} }),
      reserveWarmSession: jest.fn().mockResolvedValue(null),
    });

    const result = await initializeAgentSession(
      {
        agentId: 'agent-copilot',
        provider: 'github-copilot',
      },
      deps as any
    );

    expect(result.status).toBe(200);
    expect(result.body.provider).toBe('copilot');

    const sessionConfig = await readSessionConfig(root, 'agent-copilot', result.body.sessionId);
    expect(sessionConfig.providerSettings.chatProvider).toBe('copilot');
  });

  describe('authenticated acquisition scope', () => {
    const human = { authMode: 'email' as const, userEmail: 'owner@example.test' };
    const other = { authMode: 'email' as const, userEmail: 'other@example.test' };
    const params = {
      agentId: 'agent-1',
      workspaceId: 'workspace-1',
      context: 'remote-desktop',
      remotelyInitiated: true,
    };
    const seed = async (remoteAuth: any = human, extra: Record<string, any> = {}) => {
      await writeSessionConfig(root, 'agent-1', 'existing-desktop', {
        workspaceId: 'workspace-1',
        context: 'remote-desktop',
        remotelyInitiated: true,
        remoteAuth,
        title: 'Keep my title',
        titleSource: 'user',
        customField: 'keep',
        providerSettings: { chatProvider: 'claude', chatModel: 'claude-3-7-sonnet' },
        ...extra,
      });
    };
    afterEach(() => jest.restoreAllMocks());

    it('persists current authenticated scope before same-human reuse succeeds', async () => {
      await seed(human, { taskId: 'legacy-task' });
      const currentAuth = { ...human, authMode: 'user' as const };
      const result = await initializeAgentSession(
        { ...params, remoteAuth: currentAuth },
        createDeps() as any
      );
      expect(result.status).toBe(200);
      expect(result.body.sessionId).toBe('existing-desktop');
      const config = await readSessionConfig(root, 'agent-1', result.body.sessionId);
      expect(config.remoteAuth).toEqual(currentAuth);
      expect(config.workspaceId).toBe('workspace-1');
      expect(config.title).toBe('Keep my title');
      expect(config.customField).toBe('keep');
      expect(config.taskId).toBeUndefined();
    });

    it.each([
      ['different human', other],
      ['absent human', undefined],
      ['API key with claimed email', { authMode: 'api_key', userEmail: human.userEmail }],
    ])('isolates an existing human inbox from %s acquisition', async (_label, remoteAuth) => {
      await seed();
      const result = await initializeAgentSession(
        { ...params, remoteAuth: remoteAuth as any },
        createDeps() as any
      );
      expect(result.status).toBe(200);
      expect(result.body.sessionId).not.toBe('existing-desktop');
      expect((await readSessionConfig(root, 'agent-1', 'existing-desktop')).remoteAuth).toEqual(
        human
      );
      const config = await readSessionConfig(root, 'agent-1', result.body.sessionId);
      expect(config.remoteAuth).toEqual(remoteAuth);
    });

    it('does not grant a human an unbound existing inbox', async () => {
      await seed(undefined, { remoteAuth: undefined });
      const result = await initializeAgentSession(
        { ...params, remoteAuth: human },
        createDeps() as any
      );
      expect(result.status).toBe(200);
      expect(result.body.sessionId).not.toBe('existing-desktop');
      expect(
        (await readSessionConfig(root, 'agent-1', 'existing-desktop')).remoteAuth
      ).toBeUndefined();
      expect((await readSessionConfig(root, 'agent-1', result.body.sessionId)).remoteAuth).toEqual(
        human
      );
    });

    it('does not reuse another workspace for the same human', async () => {
      await seed();
      const result = await initializeAgentSession(
        { ...params, workspaceId: 'workspace-2', remoteAuth: human },
        createDeps() as any
      );
      expect(result.status).toBe(200);
      expect(result.body.sessionId).not.toBe('existing-desktop');
      expect((await readSessionConfig(root, 'agent-1', result.body.sessionId)).workspaceId).toBe(
        'workspace-2'
      );
    });

    it('preserves metadata-free local/public inbox reuse without credential scope', async () => {
      await seed(undefined, { remoteAuth: undefined });
      const result = await initializeAgentSession(params, createDeps() as any);
      expect(result.status).toBe(200);
      expect(result.body.sessionId).toBe('existing-desktop');
      expect(
        (await readSessionConfig(root, 'agent-1', result.body.sessionId)).remoteAuth
      ).toBeUndefined();
    });

    it('persists authenticated metadata on an unbound warm session without inventing workspace scope', async () => {
      await writeSessionConfig(root, 'agent-1', 'warm-scope', { customField: 'keep' });
      const deps = createDeps({
        reserveWarmSession: jest.fn().mockResolvedValue({ sessionId: 'warm-scope' }),
      });
      const result = await initializeAgentSession(
        { agentId: 'agent-1', remoteAuth: human },
        deps as any
      );
      expect(result.status).toBe(200);
      expect(result.body.sessionId).toBe('warm-scope');
      const config = await readSessionConfig(root, 'agent-1', 'warm-scope');
      expect(config.remoteAuth).toEqual(human);
      expect(config.workspaceId).toBeUndefined();
      expect(config.customField).toBe('keep');
    });

    it.each([
      ['different human', other],
      ['absent human', undefined],
    ])('does not lend a bound warm session to %s', async (_label, remoteAuth) => {
      await writeSessionConfig(root, 'agent-1', 'warm-scope', { remoteAuth: human });
      const deps = createDeps({
        reserveWarmSession: jest.fn().mockResolvedValue({ sessionId: 'warm-scope' }),
      });
      const result = await initializeAgentSession(
        { agentId: 'agent-1', remoteAuth: remoteAuth as any },
        deps as any
      );
      expect(result.status).toBe(200);
      expect(result.body.sessionId).not.toBe('warm-scope');
      expect((await readSessionConfig(root, 'agent-1', 'warm-scope')).remoteAuth).toEqual(human);
    });

    it('fails warm acquisition when its config is missing', async () => {
      const deps = createDeps({
        reserveWarmSession: jest.fn().mockResolvedValue({ sessionId: 'missing-warm' }),
      });
      const result = await initializeAgentSession(
        { agentId: 'agent-1', remoteAuth: human },
        deps as any
      );
      expect(result.status).toBe(500);
      expect(result.body.success).toBe(false);
    });

    it.each(['warm', 'reuse'])(
      'fails %s acquisition when durable scope write fails',
      async mode => {
        if (mode === 'reuse') await seed();
        else await writeSessionConfig(root, 'agent-1', 'warm-scope', {});
        jest
          .spyOn(sessionConfigUtils, 'patchSessionConfigFile')
          .mockRejectedValueOnce(new Error('durable write failed'));
        const deps = createDeps({
          reserveWarmSession: jest.fn().mockResolvedValue({ sessionId: 'warm-scope' }),
        });
        const result = await initializeAgentSession(
          mode === 'reuse'
            ? { ...params, remoteAuth: human }
            : { agentId: 'agent-1', remoteAuth: human },
          deps as any
        );
        expect(result.status).toBe(500);
        expect(result.body.success).toBe(false);
      }
    );

    it.each(['principal', 'workspace', 'missing config'])(
      'rechecks %s inside the config queue',
      async change => {
        await seed();
        const realPatch = sessionConfigUtils.patchSessionConfigFile;
        jest
          .spyOn(sessionConfigUtils, 'patchSessionConfigFile')
          .mockImplementationOnce(async (configPath, callback) => {
            if (change === 'missing config') await fsPromises.unlink(configPath);
            else
              await realPatch(configPath, () =>
                change === 'principal' ? { remoteAuth: other } : { workspaceId: 'workspace-other' }
              );
            await realPatch(configPath, callback);
          });
        const result = await initializeAgentSession(
          { ...params, remoteAuth: human },
          createDeps() as any
        );
        expect(result.status).toBe(500);
        expect(result.body.success).toBe(false);
        if (change !== 'missing config') {
          const config = await readSessionConfig(root, 'agent-1', 'existing-desktop');
          if (change === 'principal') expect(config.remoteAuth).toEqual(other);
          else expect(config.workspaceId).toBe('workspace-other');
        }
      }
    );

    it('preserves current concurrent fields in the queued scope merge', async () => {
      await seed();
      const realPatch = sessionConfigUtils.patchSessionConfigFile;
      jest
        .spyOn(sessionConfigUtils, 'patchSessionConfigFile')
        .mockImplementationOnce(async (configPath, callback) => {
          await realPatch(configPath, () => ({
            customField: 'updated concurrently',
            title: 'Concurrent title',
            titleSource: 'user',
          }));
          await realPatch(configPath, callback);
        });
      const result = await initializeAgentSession(
        { ...params, remoteAuth: human },
        createDeps() as any
      );
      expect(result.status).toBe(200);
      const config = await readSessionConfig(root, 'agent-1', result.body.sessionId);
      expect(config.customField).toBe('updated concurrently');
      expect(config.title).toBe('Concurrent title');
    });

    it('keeps cold authenticated scope durable and metadata-free cold scope absent', async () => {
      const authenticated = await initializeAgentSession(
        { ...params, remoteAuth: human },
        createDeps() as any
      );
      expect(authenticated.status).toBe(200);
      const config = await readSessionConfig(root, 'agent-1', authenticated.body.sessionId);
      expect(config.remoteAuth).toEqual(human);
      expect(config.workspaceId).toBe('workspace-1');
      const local = await initializeAgentSession({ agentId: 'agent-1' }, createDeps() as any);
      expect(local.status).toBe(200);
      expect(
        (await readSessionConfig(root, 'agent-1', local.body.sessionId)).remoteAuth
      ).toBeUndefined();
    });
  });
});
