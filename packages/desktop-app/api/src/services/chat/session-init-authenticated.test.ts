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
