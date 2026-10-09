/// <reference types="jest" />
import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('../chat/chat-orchestrator-service', () => ({
  setSessionPendingApproval: jest.fn(),
  wasSessionFinalized: jest.fn(() => false),
}));

import { setSessionPendingApproval, wasSessionFinalized } from '../chat/chat-orchestrator-service';
import { PausedToolService, type PendingApprovalEntry } from './paused-tool-service';
import { createToolPresentation } from '@aglit-ai/types';
import { clearSessionPathResolverCache } from '../chat/session-path-resolver';

// Model the canonical owned session that exists before its approval is requested.
const ensureOwnedToolUsePath = (toolUsePath: string): void => {
  fs.mkdirSync(toolUsePath, { recursive: true });
  const sessionPath = path.dirname(toolUsePath);
  const configPath = path.join(sessionPath, 'session-config.json');
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        agentId: path.basename(path.dirname(path.dirname(sessionPath))),
        sessionId: path.basename(sessionPath),
      })
    );
  }
};

type StorageMock = {
  userDataPath?: string;
  getFullFilePath: (parts: string[]) => string;
  list: jest.Mock<Promise<string[]>, [string]>;
  get: jest.Mock<Promise<PendingApprovalEntry | undefined>, [string, string]>;
  put: jest.Mock<Promise<void>, [string, string, PendingApprovalEntry]>;
  delete: jest.Mock<Promise<void>, [string, string]>;
};

const createStorageMock = (
  seed: Record<string, PendingApprovalEntry> = {}
): { storage: StorageMock; store: Map<string, PendingApprovalEntry> } => {
  const store = new Map<string, PendingApprovalEntry>(Object.entries(seed));
  const storage: StorageMock = {
    getFullFilePath(parts) {
      if (!this.userDataPath) throw new Error('No fixture root');
      return path.join(this.userDataPath, ...parts);
    },
    list: jest.fn(async (_prefix: string) => Array.from(store.keys())),
    get: jest.fn(async (_namespace: string, key: string) => store.get(key)),
    put: jest.fn(async (_namespace: string, key: string, value: PendingApprovalEntry) => {
      store.set(key, value);
    }),
    delete: jest.fn(async (_namespace: string, key: string) => {
      store.delete(key);
    }),
  };
  return { storage, store };
};

const buildEntry = (overrides: Partial<PendingApprovalEntry> = {}): PendingApprovalEntry => ({
  id: 'approval-1',
  agentId: 'agent-1',
  toolName: 'p1_system',
  presentation: createToolPresentation({
    toolName: 'p1_system',
    resolvedToolId: 'p1_system',
    displayName: 'System',
  }),
  arguments: {},
  sessionId: 'session-1',
  requestedAt: new Date().toISOString(),
  status: 'pending',
  ...overrides,
});

describe('PausedToolService pending-approval session sync', () => {
  const setSessionPendingApprovalMock = setSessionPendingApproval as jest.MockedFunction<
    typeof setSessionPendingApproval
  >;
  const wasSessionFinalizedMock = wasSessionFinalized as jest.MockedFunction<
    typeof wasSessionFinalized
  >;

  beforeEach(() => {
    clearSessionPathResolverCache();
    setSessionPendingApprovalMock.mockReset();
    wasSessionFinalizedMock.mockReset();
    wasSessionFinalizedMock.mockReturnValue(false);
  });

  it('keeps session pending=true when resolving one approval while another is still pending', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    service.registerPendingApproval(buildEntry({ id: 'approval-a' }));
    service.registerPendingApproval(buildEntry({ id: 'approval-b' }));
    setSessionPendingApprovalMock.mockClear();

    service.resolvePendingApproval('approval-a', { status: 'approved' });

    expect(setSessionPendingApprovalMock).toHaveBeenCalledWith(
      'session-1',
      true,
      expect.any(Object)
    );
    expect(service.getPendingApproval('approval-b')?.status).toBe('pending');
  });

  it('lists grouped native approvals and retains remaining requests after one decision', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();
    service.registerPendingApproval(
      buildEntry({ id: 'group-a', requestedAt: new Date(Date.now() - 1000).toISOString() })
    );
    service.registerPendingApproval(
      buildEntry({ id: 'group-b', requestedAt: new Date().toISOString() })
    );
    service.registerPendingApproval(buildEntry({ id: 'manual', pausedType: 'manual' }));
    service.registerPendingApproval(buildEntry({ id: 'other-chat', sessionId: 'other-session' }));
    expect(service.getSessionPendingApprovals('session-1').map(entry => entry.id)).toEqual([
      'group-a',
      'group-b',
    ]);
    service.resolvePendingApproval('group-a', { status: 'approved' });
    expect(service.getSessionPendingApprovals('session-1').map(entry => entry.id)).toEqual([
      'group-b',
    ]);
    service.resolvePendingApproval('group-b', { status: 'rejected' });
    expect(service.getSessionPendingApprovals('session-1')).toEqual([]);
    expect(service.getPendingApproval('other-chat')?.status).toBe('pending');
  });

  it('sets session pending=false when the last pending approval resolves', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    service.registerPendingApproval(buildEntry({ id: 'approval-only' }));
    setSessionPendingApprovalMock.mockClear();

    service.resolvePendingApproval('approval-only', { status: 'approved' });

    expect(setSessionPendingApprovalMock).toHaveBeenCalledWith(
      'session-1',
      false,
      expect.any(Object)
    );
  });

  it('drops obsolete respond_to_user manual waits instead of restoring completed chats', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-legacy-response-wait-'));
    const sessionPath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', 'session-1');
    fs.mkdirSync(sessionPath, { recursive: true });
    const entry = buildEntry({
      id: 'legacy-response-wait',
      pausedType: 'manual',
      arguments: { action: 'respond_to_user', finalMessage: 'Already delivered.' },
      sessionPath,
    });
    const { storage } = createStorageMock({ [entry.id]: entry });

    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    expect(service.listPendingApprovalsForSession('session-1')).toHaveLength(0);
    expect(storage.delete).toHaveBeenCalledWith('tool-approvals', entry.id);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('accepts only request_clarification as a manual interaction', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    service.registerUserInputRequest(
      buildEntry({
        id: 'invalid-manual-response',
        pausedType: 'manual',
        arguments: { action: 'respond_to_user' },
      })
    );

    expect(service.getPendingApproval('invalid-manual-response')).toBeUndefined();
    expect(storage.put).not.toHaveBeenCalledWith(
      'tool-approvals',
      'invalid-manual-response',
      expect.anything()
    );
  });

  it('keeps clarification interactions authoritative while awaiting raw user input', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();
    wasSessionFinalizedMock.mockReturnValue(true);

    service.registerUserInputRequest(
      buildEntry({
        id: 'waiting-for-user-reply',
        pausedType: 'manual',
        arguments: { action: 'request_clarification', summary: 'Which target should I use?' },
        manualActions: [],
      })
    );

    expect(service.listPendingApprovalsForSession('session-1')).toMatchObject([
      { id: 'waiting-for-user-reply', pausedType: 'manual', status: 'pending' },
    ]);
    expect(service.getSessionPausedAction('session-1')).toMatchObject({
      id: 'waiting-for-user-reply',
      type: 'manual',
      status: 'pending',
    });
  });

  it('re-hydrates session pending state from stored pending approvals on startup', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-service-rehydrate-'));
    const sessionPath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', 'session-1');
    fs.mkdirSync(sessionPath, { recursive: true });
    const { storage } = createStorageMock({
      'approval-live': buildEntry({ id: 'approval-live', status: 'pending', sessionPath }),
      'approval-done': buildEntry({ id: 'approval-done', status: 'approved', sessionPath }),
    });

    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    expect(setSessionPendingApprovalMock).toHaveBeenCalledWith(
      'session-1',
      true,
      expect.any(Object)
    );
    expect(service.listPendingApprovalsForSession('session-1')).toHaveLength(1);
    expect(service.listPendingApprovalsForSession('session-1')[0]?.id).toBe('approval-live');
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('lists only sessions that still have a pending native approval', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    service.registerPendingApproval(
      buildEntry({ id: 'approval-session-1', sessionId: 'session-1', status: 'pending' })
    );
    service.registerPendingApproval(
      buildEntry({ id: 'approval-session-2', sessionId: 'session-2', status: 'pending' })
    );
    service.registerPendingApproval(
      buildEntry({ id: 'approval-resolved', sessionId: 'session-3', status: 'pending' })
    );
    service.resolvePendingApproval('approval-resolved', { status: 'approved' });

    expect(service.listPendingApprovalSessionIds().sort()).toEqual(['session-1', 'session-2']);
  });

  it('filters out resolved approvals from pending session queries', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    service.registerPendingApproval(buildEntry({ id: 'approval-pending', status: 'pending' }));
    service.registerPendingApproval(buildEntry({ id: 'approval-resolved', status: 'pending' }));
    service.resolvePendingApproval('approval-resolved', { status: 'approved' });

    const pending = service.listPendingApprovalsForSession('session-1');
    expect(pending).toHaveLength(1);
    expect(pending[0]?.id).toBe('approval-pending');
  });

  it('drops stale pending approvals when tool-use evidence shows completion', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-service-'));
    const sessionPath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', 'session-1');
    const toolUsePath = path.join(sessionPath, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);

    const toolExecutionId = 'approval-stale';
    const pendingFilePath = path.join(toolUsePath, `2026-02-16T10-00-00Z_${toolExecutionId}.json`);
    const completedFilePath = path.join(
      toolUsePath,
      `2026-02-16T10-00-10Z_${toolExecutionId}.json`
    );
    fs.writeFileSync(
      pendingFilePath,
      JSON.stringify({ response: { status: 'pending_approval' }, metadata: { status: 'pending' } }),
      'utf8'
    );
    fs.writeFileSync(
      completedFilePath,
      JSON.stringify({
        response: { isError: false, content: [] },
        metadata: { completedAt: 'now' },
      }),
      'utf8'
    );

    const staleEntry = buildEntry({
      id: toolExecutionId,
      sessionPath,
      requestedAt: new Date().toISOString(),
      status: 'pending',
    });
    const { storage } = createStorageMock({
      [toolExecutionId]: staleEntry,
    });

    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    expect(service.listPendingApprovalsForSession('session-1')).toHaveLength(0);
    expect(storage.delete).toHaveBeenCalledWith('tool-approvals', toolExecutionId);

    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('drops stored pending approvals that do not include canonical tool presentation', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-service-invalid-'));
    const sessionPath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', 'session-1');
    fs.mkdirSync(sessionPath, { recursive: true });

    const invalidEntry = {
      ...buildEntry({ id: 'approval-invalid', sessionPath }),
      presentation: {
        displayName: 'Broken Tool',
      },
    } as unknown as PendingApprovalEntry;
    const { storage } = createStorageMock({
      'approval-invalid': invalidEntry,
    });

    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    expect(service.listPendingApprovalsForSession('session-1')).toHaveLength(0);
    expect(storage.delete).toHaveBeenCalledWith('tool-approvals', 'approval-invalid');
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('treats dependency waiters as active without marking execution-owner pollers', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    const approvalId = 'approval-dependency';
    service.registerPendingApproval(buildEntry({ id: approvalId }));

    const waitPromise = service.waitForApprovalResolution(approvalId, {
      pollerKind: 'dependency_waiter',
    });

    expect(service.hasActivePoller(approvalId)).toBe(true);
    expect(service.hasExecutionOwnerPoller(approvalId)).toBe(false);

    service.resolvePendingApproval(approvalId, { status: 'approved' });
    await waitPromise;

    expect(service.hasActivePoller(approvalId)).toBe(false);
    expect(service.hasExecutionOwnerPoller(approvalId)).toBe(false);
  });

  it('marks default waiters as execution-owner pollers', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    const approvalId = 'approval-owner';
    service.registerPendingApproval(buildEntry({ id: approvalId }));

    const waitPromise = service.waitForApprovalResolution(approvalId);

    expect(service.hasActivePoller(approvalId)).toBe(true);
    expect(service.hasExecutionOwnerPoller(approvalId)).toBe(true);

    service.resolvePendingApproval(approvalId, { status: 'approved' });
    await waitPromise;

    expect(service.hasActivePoller(approvalId)).toBe(false);
    expect(service.hasExecutionOwnerPoller(approvalId)).toBe(false);
  });

  it('resolves both the execution owner and a same-approval dependency waiter', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    const approvalId = 'approval-owner-and-dependency';
    service.registerPendingApproval(buildEntry({ id: approvalId }));

    const ownerWait = service.waitForApprovalResolution(approvalId);
    const dependencyWait = service.waitForApprovalResolution(approvalId, {
      pollerKind: 'dependency_waiter',
    });

    expect(service.hasExecutionOwnerPoller(approvalId)).toBe(true);
    expect(service.hasActivePoller(approvalId)).toBe(true);

    service.consumePendingApproval(approvalId, { status: 'approved' });

    await expect(Promise.all([ownerWait, dependencyWait])).resolves.toEqual([
      expect.objectContaining({ status: 'approved' }),
      expect.objectContaining({ status: 'approved' }),
    ]);
    expect(service.hasActivePoller(approvalId)).toBe(false);
    expect(service.hasExecutionOwnerPoller(approvalId)).toBe(false);
  });

  it('rejects both the execution owner and a same-approval dependency waiter', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    const approvalId = 'rejection-owner-and-dependency';
    service.registerPendingApproval(buildEntry({ id: approvalId }));

    const ownerWait = service.waitForApprovalResolution(approvalId);
    const dependencyWait = service.waitForApprovalResolution(approvalId, {
      pollerKind: 'dependency_waiter',
    });

    service.consumePendingApproval(approvalId, {
      status: 'rejected',
      message: 'User declined the command.',
    });

    await expect(Promise.all([ownerWait, dependencyWait])).resolves.toEqual([
      expect.objectContaining({
        status: 'rejected',
        entry: expect.objectContaining({ message: 'User declined the command.' }),
      }),
      expect.objectContaining({
        status: 'rejected',
        entry: expect.objectContaining({ message: 'User declined the command.' }),
      }),
    ]);
  });

  it.each([
    { approvalStatus: 'cancelled', status: 'pending' },
    { approvalStatus: 'expired', status: 'pending' },
    { approvalStatus: 'pending', status: 'cancelled' },
    { approvalStatus: 'pending', status: 'expired' },
  ])('aborts all waiters after durable terminal state %j', async metadata => {
    jest.useFakeTimers();
    try {
      const { storage } = createStorageMock();
      const service = new PausedToolService(storage as any);
      await service.ensureStorageLoaded();
      const entry = buildEntry({ executionOwnerPid: process.pid });
      service.registerPendingApproval(entry);
      service.registerPendingApproval(buildEntry({ id: 'unrelated-approval' }));
      const record = { metadata: { approvalStatus: 'pending', status: 'pending' } };
      jest.spyOn(service as any, 'readApprovalToolUseRecord').mockReturnValue({
        filePath: '/fixture/approval.json',
        record,
      });
      const owner = service.waitForApprovalResolution(entry.id);
      const dependency = service.waitForApprovalResolution(entry.id, {
        pollerKind: 'dependency_waiter',
      });
      await jest.advanceTimersByTimeAsync(500);
      expect(service.hasExecutionOwnerPoller(entry.id)).toBe(true);
      expect(service.getPendingApproval(entry.id)?.status).toBe('pending');
      record.metadata = metadata;
      await jest.advanceTimersByTimeAsync(500);
      await expect(Promise.all([owner, dependency])).resolves.toEqual([
        { status: 'aborted' },
        { status: 'aborted' },
      ]);
      expect(service.getPendingApproval(entry.id)).toBeUndefined();
      expect(service.getPendingApproval('unrelated-approval')?.status).toBe('pending');
      expect(service.hasActivePoller(entry.id)).toBe(false);
      expect((service as any).approvalResolvers.size).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not register a waiter for an already-disconnected caller', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();
    service.registerPendingApproval(buildEntry());
    const controller = new AbortController();
    controller.abort();
    await expect(
      service.waitForApprovalResolution('approval-1', {
        pollerKind: 'dependency_waiter',
        abortSignal: controller.signal,
      })
    ).resolves.toEqual({ status: 'aborted' });
    expect(service.hasActivePoller('approval-1')).toBe(false);
    expect((service as any).approvalResolvers.size).toBe(0);
    expect(service.getPendingApproval('approval-1')?.status).toBe('pending');
  });

  it('keeps the execution owner registered when a dependency waiter aborts', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    const approvalId = 'approval-aborted-dependency';
    service.registerPendingApproval(buildEntry({ id: approvalId }));
    const dependencyAbort = new AbortController();
    const ownerWait = service.waitForApprovalResolution(approvalId);
    const dependencyWait = service.waitForApprovalResolution(approvalId, {
      pollerKind: 'dependency_waiter',
      abortSignal: dependencyAbort.signal,
    });

    dependencyAbort.abort();
    await expect(dependencyWait).resolves.toEqual({ status: 'aborted' });
    expect(service.hasExecutionOwnerPoller(approvalId)).toBe(true);

    service.consumePendingApproval(approvalId, { status: 'approved' });
    await expect(ownerWait).resolves.toEqual(expect.objectContaining({ status: 'approved' }));
    expect(service.hasActivePoller(approvalId)).toBe(false);
  });

  it('rehydrates a pending approval from tool-use files for a known session', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-service-rehydrate-file-'));
    const toolExecutionId = 'approval-rehydrate';
    const sessionId = 'session-rehydrate';
    const toolUsePath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', sessionId, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    fs.writeFileSync(
      path.join(toolUsePath, `2026-03-25T08-35-13Z_${toolExecutionId}.json`),
      JSON.stringify({
        request: {
          toolName: 'p1_task',
          arguments: { name: 'Meridian Regression Testing' },
        },
        response: { status: 'pending_approval' },
        metadata: {
          agentId: 'agent-1',
          requestedAt: new Date().toISOString(),
          status: 'pending',
          presentation: {
            resolvedToolId: 'p1_task',
            displayName: 'Task',
            actionLabel: 'Create',
            appIcon: null,
            appId: null,
          },
        },
      }),
      'utf8'
    );

    const { storage } = createStorageMock();
    const service = new PausedToolService({
      ...storage,
      userDataPath: tempRoot,
    } as any);
    await service.ensureStorageLoaded();

    const entry = await service.rehydratePendingApproval(toolExecutionId, { sessionId });

    expect(entry?.id).toBe(toolExecutionId);
    expect(entry?.sessionId).toBe(sessionId);
    expect(entry?.toolName).toBe('p1_task');
    expect(entry?.presentation.displayName).toBe('Task');
    expect(service.getPendingApproval(toolExecutionId)?.status).toBe('pending');

    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('makes terminal state dominate a later pending duplicate with the same exact id', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-exact-id-terminal-'));
    const toolExecutionId = 'c270a444-41cb-49fa-a2c1-43d09f281560';
    const sessionId = 'session-exact-id-terminal';
    const toolUsePath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', sessionId, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    const completedPath = path.join(toolUsePath, `2026-08-29T10-00-12Z_${toolExecutionId}.json`);
    const duplicatePendingPath = path.join(
      toolUsePath,
      `2026-08-29T10-01-03Z_${toolExecutionId}.json`
    );
    const request = {
      toolName: 'p1_terminal',
      arguments: { command: 'POST_DEPLOY_FINAL_APPROVAL_E2E_1787997600' },
    };
    fs.writeFileSync(
      completedPath,
      JSON.stringify({
        request,
        response: { content: [{ type: 'text', text: 'completed' }], isError: false },
        metadata: {
          id: toolExecutionId,
          agentId: 'agent-1',
          status: 'completed',
          approvalStatus: 'approved',
          completedAt: '2026-08-29T10:00:13.000Z',
          isExecuting: false,
        },
      }),
      'utf8'
    );
    fs.writeFileSync(
      duplicatePendingPath,
      JSON.stringify({
        request,
        response: { status: 'pending_approval' },
        metadata: {
          id: toolExecutionId,
          agentId: 'agent-1',
          requestedAt: new Date().toISOString(),
          status: 'pending',
          approvalStatus: 'pending',
          isExecuting: true,
          presentation: { resolvedToolId: 'p1_terminal', displayName: 'Terminal' },
        },
      }),
      'utf8'
    );

    const staleEntry = buildEntry({
      id: toolExecutionId,
      agentId: 'agent-1',
      toolName: 'p1_terminal',
      sessionId,
      sessionPath: path.dirname(toolUsePath),
      requestedAt: new Date().toISOString(),
    });
    const { storage } = createStorageMock({ [toolExecutionId]: staleEntry });
    const service = new PausedToolService({ ...storage, userDataPath: tempRoot } as any);
    await service.ensureStorageLoaded();

    const entry = await service.rehydratePendingApproval(toolExecutionId, { sessionId });
    const sessionEntries = await service.rehydratePendingApprovalsForSession(sessionId);
    const reconciledDuplicate = JSON.parse(fs.readFileSync(duplicatePendingPath, 'utf8'));

    expect(entry).toBeNull();
    expect(sessionEntries).toEqual([]);
    expect(service.getPendingApproval(toolExecutionId)).toBeUndefined();
    expect(reconciledDuplicate.metadata).toEqual(
      expect.objectContaining({
        status: 'completed',
        approvalStatus: 'approved',
        isExecuting: false,
        resolutionSourceToolUseFile: path.basename(completedPath),
      })
    );
    expect(reconciledDuplicate.response).toEqual(expect.objectContaining({ isError: false }));

    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('does not resurrect a just-consumed approval from stale tool-use state', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-consumed-race-'));
    const toolExecutionId = 'approval-consumed';
    const sessionId = 'session-consumed';
    const toolUsePath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', sessionId, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    const toolUseFilePath = path.join(toolUsePath, `2026-03-25T08-35-13Z_${toolExecutionId}.json`);
    fs.writeFileSync(
      toolUseFilePath,
      JSON.stringify({
        request: { toolName: 'p1_task', arguments: { name: 'Consumed approval' } },
        response: { status: 'pending_approval' },
        metadata: {
          agentId: 'agent-1',
          requestedAt: new Date().toISOString(),
          status: 'pending',
          approvalStatus: 'pending',
          presentation: { resolvedToolId: 'p1_task', displayName: 'Task' },
        },
      }),
      'utf8'
    );

    const { storage } = createStorageMock();
    const service = new PausedToolService({ ...storage, userDataPath: tempRoot } as any);
    await service.ensureStorageLoaded();
    service.registerPendingApproval(
      buildEntry({ id: toolExecutionId, sessionId, sessionPath: path.dirname(toolUsePath) })
    );

    service.consumePendingApproval(toolExecutionId, { status: 'approved' });
    const rehydrated = await service.rehydratePendingApproval(toolExecutionId, { sessionId });

    expect(rehydrated).toBeNull();
    expect(service.getPendingApproval(toolExecutionId)).toBeUndefined();

    const persisted = JSON.parse(fs.readFileSync(toolUseFilePath, 'utf8')) as Record<string, any>;
    expect(persisted?.metadata).toEqual(
      expect.objectContaining({
        status: 'approved',
        approvalStatus: 'approved',
      })
    );
    expect(persisted?.response).toEqual(
      expect.objectContaining({
        status: 'approved',
      })
    );
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('reconciles expired tool-use approvals to an explicit terminal state', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-service-expired-file-'));
    const toolExecutionId = 'approval-expired';
    const sessionId = 'session-expired';
    const toolUsePath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', sessionId, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    const filePath = path.join(toolUsePath, `2026-03-25T08-35-13Z_${toolExecutionId}.json`);
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        request: { toolName: 'p1_task', arguments: { name: 'Expired approval' } },
        response: { status: 'pending_approval' },
        metadata: {
          agentId: 'agent-1',
          requestedAt: new Date(Date.now() - 73 * 60 * 60 * 1000).toISOString(),
          status: 'pending',
          approvalStatus: 'pending',
          isExecuting: true,
          presentation: { resolvedToolId: 'p1_task', displayName: 'Task' },
        },
      }),
      'utf8'
    );
    const { storage } = createStorageMock();
    const renameSpy = jest.spyOn(fs.promises, 'rename');
    const directWriteSpy = jest.spyOn(fs.promises, 'writeFile');
    const service = new PausedToolService({ ...storage, userDataPath: tempRoot } as any);
    await service.ensureStorageLoaded();

    const entry = await service.rehydratePendingApproval(toolExecutionId, { sessionId });
    const persisted = JSON.parse(fs.readFileSync(filePath, 'utf8'));

    expect(entry).toBeNull();
    expect(service.getPendingApproval(toolExecutionId)).toBeUndefined();
    expect(persisted.response.status).toBe('expired');
    expect(persisted.metadata).toEqual(
      expect.objectContaining({
        status: 'expired',
        approvalStatus: 'expired',
        isExecuting: false,
      })
    );
    expect(renameSpy).toHaveBeenCalledWith(expect.stringMatching(/\.tmp$/), filePath);
    expect(directWriteSpy).not.toHaveBeenCalled();
    expect(fs.readdirSync(toolUsePath).filter(name => name.endsWith('.tmp'))).toEqual([]);
    renameSpy.mockRestore();
    directWriteSpy.mockRestore();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('clears expired in-memory and stored approval state when tool-use is already terminal', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-terminal-expired-'));
    const toolExecutionId = 'approval-already-terminal';
    const sessionId = 'session-already-terminal';
    const toolUsePath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', sessionId, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    fs.writeFileSync(
      path.join(toolUsePath, `2026-03-25T08-35-13Z_${toolExecutionId}.json`),
      JSON.stringify({
        request: { toolName: 'p1_task', arguments: {} },
        response: { status: 'approved' },
        metadata: {
          agentId: 'agent-1',
          requestedAt: new Date(Date.now() - 73 * 60 * 60 * 1000).toISOString(),
          status: 'approved',
          approvalStatus: 'approved',
          isExecuting: false,
        },
      }),
      'utf8'
    );
    const { storage, store } = createStorageMock();
    const service = new PausedToolService({ ...storage, userDataPath: tempRoot } as any);
    await service.ensureStorageLoaded();
    const staleEntry = buildEntry({
      id: toolExecutionId,
      sessionId,
      sessionPath: path.dirname(toolUsePath),
      requestedAt: new Date(Date.now() - 73 * 60 * 60 * 1000).toISOString(),
    });
    (service as any).pendingApprovals.set(toolExecutionId, staleEntry);
    store.set(toolExecutionId, staleEntry);

    const entry = await service.rehydratePendingApproval(toolExecutionId, { sessionId });

    expect(entry).toBeNull();
    expect(service.getPendingApproval(toolExecutionId)).toBeUndefined();
    expect(store.has(toolExecutionId)).toBe(false);
    expect(storage.delete).toHaveBeenCalledWith('tool-approvals', toolExecutionId);
    expect(setSessionPendingApprovalMock).toHaveBeenLastCalledWith(
      sessionId,
      false,
      expect.objectContaining({ pausedAction: null })
    );
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('preserves canonical approval JSON and cleans temp files when atomic rename fails', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-atomic-failure-'));
    const toolExecutionId = 'approval-atomic-failure';
    const sessionId = 'session-atomic-failure';
    const toolUsePath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', sessionId, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    const filePath = path.join(toolUsePath, `2026-03-25T08-35-13Z_${toolExecutionId}.json`);
    const original = {
      request: { toolName: 'p1_task', arguments: {} },
      response: { status: 'pending_approval' },
      metadata: {
        agentId: 'agent-1',
        requestedAt: new Date(Date.now() - 73 * 60 * 60 * 1000).toISOString(),
        status: 'pending',
        approvalStatus: 'pending',
        isExecuting: true,
        presentation: { resolvedToolId: 'p1_task', displayName: 'Task' },
      },
    };
    fs.writeFileSync(filePath, JSON.stringify(original), 'utf8');
    const renameSpy = jest
      .spyOn(fs.promises, 'rename')
      .mockRejectedValue(new Error('simulated rename failure'));
    const { storage } = createStorageMock();
    const service = new PausedToolService({ ...storage, userDataPath: tempRoot } as any);
    await service.ensureStorageLoaded();

    await expect(
      (service as any).atomicWriteToolUseJson(filePath, { response: { status: 'expired' } })
    ).rejects.toThrow('simulated rename failure');

    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual(original);
    expect(fs.readdirSync(toolUsePath).filter(name => name.endsWith('.tmp'))).toEqual([]);
    renameSpy.mockRestore();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('rehydrates session pending approvals from tool-use files when approval storage is empty', async () => {
    const tempRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'paused-tool-service-rehydrate-session-')
    );
    const toolExecutionId = 'approval-session-scan';
    const sessionId = 'session-scan';
    const toolUsePath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', sessionId, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    fs.writeFileSync(
      path.join(toolUsePath, `2026-03-25T08-35-13Z_${toolExecutionId}.json`),
      JSON.stringify({
        request: {
          toolName: 'p1_file',
          arguments: { action: 'write', file_path: '/tmp/approval.txt' },
        },
        response: { status: 'pending_approval' },
        metadata: {
          id: toolExecutionId,
          agentId: 'agent-1',
          requestedAt: new Date().toISOString(),
          status: 'pending',
          presentation: {
            resolvedToolId: 'p1_file',
            displayName: 'File',
            actionLabel: 'Write',
            appIcon: null,
            appId: null,
          },
        },
      }),
      'utf8'
    );

    const { storage } = createStorageMock();
    const service = new PausedToolService({
      ...storage,
      userDataPath: tempRoot,
    } as any);
    await service.ensureStorageLoaded();

    const entries = await service.rehydratePendingApprovalsForSession(sessionId);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBe(toolExecutionId);
    expect(entries[0]?.toolName).toBe('p1_file');
    expect(service.getPendingApproval(toolExecutionId)?.status).toBe('pending');

    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('does not scan unrelated sessions when recovery lacks an exact session id', async () => {
    const tempRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'paused-tool-service-rehydrate-global-')
    );
    const toolExecutionId = 'approval-global';
    const sessionId = 'session-global';
    const toolUsePath = path.join(tempRoot, 'agents', 'agent-2', 'sessions', sessionId, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    fs.writeFileSync(
      path.join(toolUsePath, `2026-03-25T08-35-13Z_${toolExecutionId}.json`),
      JSON.stringify({
        request: {
          toolName: 'p1_system',
          arguments: { action: 'wait' },
        },
        response: { status: 'pending_approval' },
        metadata: {
          agentId: 'agent-2',
          requestedAt: new Date().toISOString(),
          approvalStatus: 'pending',
          presentation: {
            resolvedToolId: 'p1_system',
            displayName: 'System',
            actionLabel: 'Run',
            appIcon: null,
            appId: null,
          },
        },
      }),
      'utf8'
    );

    const { storage } = createStorageMock();
    const service = new PausedToolService({
      ...storage,
      userDataPath: tempRoot,
    } as any);
    await service.ensureStorageLoaded();

    const entry = await service.rehydratePendingApproval(toolExecutionId);

    expect(entry).toBeNull();
    expect(service.listPendingApprovalsForSession(sessionId)).toHaveLength(0);

    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('recovers the owned approval when an ownerless global session shell also exists', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-owned-shell-'));
    const sessionId = 'owned-shell';
    const toolUsePath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', sessionId, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    fs.mkdirSync(path.join(tempRoot, 'sessions', sessionId, 'tool-use'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(toolUsePath, 'now_owned-approval.json'),
      JSON.stringify({
        request: { toolName: 'p1_file', arguments: { action: 'view' } },
        response: { status: 'pending_approval' },
        metadata: {
          id: 'owned-approval',
          agentId: 'agent-1',
          requestedAt: new Date().toISOString(),
          status: 'pending',
          presentation: { resolvedToolId: 'p1_file', displayName: 'File' },
        },
      })
    );
    const { storage } = createStorageMock();
    const service = new PausedToolService({
      ...storage,
      userDataPath: tempRoot,
    } as any);
    try {
      await service.ensureStorageLoaded();
      const entries = await service.rehydratePendingApprovalsForSession(sessionId);
      expect(entries.map(entry => entry.id)).toEqual(['owned-approval']);
      expect(entries[0].sessionPath).toBe(path.dirname(toolUsePath));
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('refuses ambiguous owned sessions without restoring either approval', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-ambiguous-'));
    const sessionId = 'ambiguous-approval-session';
    for (const agentId of ['agent-1', 'agent-2']) {
      ensureOwnedToolUsePath(
        path.join(tempRoot, 'agents', agentId, 'sessions', sessionId, 'tool-use')
      );
    }
    const { storage } = createStorageMock();
    const service = new PausedToolService({
      ...storage,
      userDataPath: tempRoot,
    } as any);
    try {
      await service.ensureStorageLoaded();
      await expect(service.rehydratePendingApprovalsForSession(sessionId)).rejects.toThrow(
        'Ambiguous session ownership'
      );
      expect(service.listPendingApprovalsForSession(sessionId)).toEqual([]);
      expect(storage.put).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('ignores pending approvals for finalized sessions and hides stale paused actions', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    wasSessionFinalizedMock.mockImplementation(sessionId => sessionId === 'session-1');

    service.registerPendingApproval(buildEntry({ id: 'approval-finalized' }));

    expect(service.listPendingApprovalsForSession('session-1')).toHaveLength(0);
    expect(service.getSessionPausedAction('session-1')).toBeNull();
    expect(service.getPendingApproval('approval-finalized')).toBeUndefined();
  });

  it('drops persisted pending approvals when the session already has respond_to_user evidence', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-service-finalized-'));
    const sessionPath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', 'session-1');
    const toolUsePath = path.join(sessionPath, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    fs.writeFileSync(
      path.join(toolUsePath, '2026-03-29T19-30-32Z_final.json'),
      JSON.stringify({
        request: {
          toolName: 'p1_system',
          arguments: { action: 'respond_to_user' },
        },
        metadata: {
          status: 'completed',
          completedAt: '2026-03-29T19:30:32.629Z',
        },
        isError: false,
      }),
      'utf8'
    );

    const approvalId = 'approval-after-final';
    const { storage } = createStorageMock({
      [approvalId]: buildEntry({
        id: approvalId,
        sessionPath,
        requestedAt: '2026-03-29T19:00:00.000Z',
      }),
    });

    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    expect(service.listPendingApprovalsForSession('session-1')).toHaveLength(0);
    expect(service.getSessionPausedAction('session-1')).toBeNull();
    expect(storage.delete).toHaveBeenCalledWith('tool-approvals', approvalId);

    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('keeps a resumed-session approval when respond_to_user evidence belongs to an older turn', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-service-resumed-'));
    const sessionPath = path.join(tempRoot, 'agents', 'agent-1', 'sessions', 'session-1');
    const toolUsePath = path.join(sessionPath, 'tool-use');
    ensureOwnedToolUsePath(toolUsePath);
    fs.writeFileSync(
      path.join(toolUsePath, '2026-03-29T19-30-32Z_final.json'),
      JSON.stringify({
        request: {
          toolName: 'p1_system',
          arguments: { action: 'respond_to_user' },
        },
        metadata: {
          status: 'completed',
          completedAt: '2026-03-29T19:30:32.629Z',
        },
        isError: false,
      }),
      'utf8'
    );

    const { storage } = createStorageMock();
    (storage as any).userDataPath = tempRoot;
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();
    service.registerPendingApproval(
      buildEntry({
        id: 'approval-resumed-turn',
        sessionPath,
        requestedAt: '2026-03-29T20:00:00.000Z',
      })
    );

    expect(service.getPendingApproval('approval-resumed-turn')?.status).toBe('pending');
    expect(service.listPendingApprovalsForSession('session-1')).toHaveLength(1);

    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('drops a pending approval when the session completed through a normal assistant response', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-service-response-'));
    const sessionPath = path.join(tempRoot, 'sessions', 'session-1');
    const respondedAt = new Date(Date.now() - 1_000).toISOString();
    const requestedAt = new Date(Date.now() - 2_000).toISOString();
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        awaitingUserMessage: true,
        respondedAt,
      }),
      'utf8'
    );

    const approvalId = 'approval-before-response';
    const { storage } = createStorageMock({
      [approvalId]: buildEntry({
        id: approvalId,
        sessionPath,
        requestedAt,
      }),
    });

    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    expect(service.getPendingApproval(approvalId)).toBeUndefined();
    expect(service.listPendingApprovalsForSession('session-1')).toHaveLength(0);
    expect(storage.delete).toHaveBeenCalledWith('tool-approvals', approvalId);

    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('keeps an approval created after the last completed assistant response', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-service-new-turn-'));
    const sessionPath = path.join(tempRoot, 'sessions', 'session-1');
    const respondedAt = new Date(Date.now() - 2_000).toISOString();
    const requestedAt = new Date(Date.now() - 1_000).toISOString();
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        awaitingUserMessage: true,
        respondedAt,
      }),
      'utf8'
    );

    const approvalId = 'approval-after-response';
    const { storage } = createStorageMock({
      [approvalId]: buildEntry({
        id: approvalId,
        sessionPath,
        requestedAt,
      }),
    });

    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    expect(service.getPendingApproval(approvalId)?.status).toBe('pending');

    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('prunes a live in-memory approval after the session response completes', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paused-tool-service-live-response-'));
    const sessionPath = path.join(tempRoot, 'sessions', 'session-1');
    const respondedAt = new Date(Date.now() - 1_000).toISOString();
    const requestedAt = new Date(Date.now() - 2_000).toISOString();
    fs.mkdirSync(sessionPath, { recursive: true });
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();
    service.registerPendingApproval(
      buildEntry({
        id: 'approval-live-response',
        sessionPath,
        requestedAt,
      })
    );

    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        awaitingUserMessage: true,
        respondedAt,
      }),
      'utf8'
    );

    expect(service.getPendingApproval('approval-live-response')).toBeUndefined();
    expect(storage.delete).toHaveBeenCalledWith('tool-approvals', 'approval-live-response');

    fs.rmSync(tempRoot, { recursive: true, force: true });
  });
});
