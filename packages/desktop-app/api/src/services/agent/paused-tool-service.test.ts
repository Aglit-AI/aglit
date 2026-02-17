/// <reference types="jest" />
import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('../chat/chat-orchestrator-service', () => ({
  setSessionPendingApproval: jest.fn(),
}));

import { setSessionPendingApproval } from '../chat/chat-orchestrator-service';
import { PausedToolService, type PendingApprovalEntry } from './paused-tool-service';

type StorageMock = {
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
    list: jest.fn(async () => Array.from(store.keys())),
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
  resolvedToolId: 'p1_system',
  arguments: {},
  sessionId: 'session-1',
  requestedAt: '2026-02-16T08:00:00.000Z',
  status: 'pending',
  ...overrides,
});

describe('PausedToolService pending-approval session sync', () => {
  const setSessionPendingApprovalMock = setSessionPendingApproval as jest.MockedFunction<
    typeof setSessionPendingApproval
  >;

  beforeEach(() => {
    setSessionPendingApprovalMock.mockReset();
  });

  it('keeps session pending=true when resolving one approval while another is still pending', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    service.registerPendingApproval(buildEntry({ id: 'approval-a' }));
    service.registerPendingApproval(buildEntry({ id: 'approval-b' }));
    setSessionPendingApprovalMock.mockClear();

    service.resolvePendingApproval('approval-a', { status: 'approved' });

    expect(setSessionPendingApprovalMock).toHaveBeenCalledWith('session-1', true);
    expect(service.getPendingApproval('approval-b')?.status).toBe('pending');
  });

  it('sets session pending=false when the last pending approval resolves', async () => {
    const { storage } = createStorageMock();
    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    service.registerPendingApproval(buildEntry({ id: 'approval-only' }));
    setSessionPendingApprovalMock.mockClear();

    service.resolvePendingApproval('approval-only', { status: 'approved' });

    expect(setSessionPendingApprovalMock).toHaveBeenCalledWith('session-1', false);
  });

  it('re-hydrates session pending state from stored pending approvals on startup', async () => {
    const { storage } = createStorageMock({
      'approval-live': buildEntry({ id: 'approval-live', status: 'pending' }),
      'approval-done': buildEntry({ id: 'approval-done', status: 'approved' }),
    });

    const service = new PausedToolService(storage as any);
    await service.ensureStorageLoaded();

    expect(setSessionPendingApprovalMock).toHaveBeenCalledWith('session-1', true);
    expect(service.listPendingApprovalsForSession('session-1')).toHaveLength(1);
    expect(service.listPendingApprovalsForSession('session-1')[0]?.id).toBe('approval-live');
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
    fs.mkdirSync(toolUsePath, { recursive: true });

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
});
