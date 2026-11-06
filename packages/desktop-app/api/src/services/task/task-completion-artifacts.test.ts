/// <reference types="jest" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { parseTaskCompletionArtifacts } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';
import { invalidateManagedResourcesSnapshotCache } from '../workspace/workspace-service';

Object.assign(globalThis, { ReadableStream, MessageChannel, MessagePort });
const { TaskService } = require('./task-service') as typeof import('./task-service');

const artifacts = [
  {
    title: 'Design document',
    url: 'https://docs.google.com/document/d/example/edit',
    kind: 'link',
  },
  { title: 'Pull request', url: 'https://github.com/aglit-ai/aglit-ai/pull/1', kind: 'link' },
  { title: 'Screenshot', url: 'https://example.com/result.png', kind: 'image' },
] as const;

describe('completion artifacts validation', () => {
  it('accepts labeled HTTPS results and empty optional results without fetching', () => {
    expect(parseTaskCompletionArtifacts(artifacts)).toEqual(artifacts);
    expect(parseTaskCompletionArtifacts([])).toEqual([]);
  });
  it.each([
    'javascript:alert(1)',
    'data:image/png;base64,x',
    'file:///private/x',
    'http://example.com',
    '//example.com',
    'https://user:password@example.com',
    'https://example.com/\npath',
    'https://example.com\\path',
    'https://',
  ])('rejects unsafe URL %s', url => {
    expect(() => parseTaskCompletionArtifacts([{ title: 'Result', url, kind: 'link' }])).toThrow();
  });
  it('rejects unknown fields, invalid labels, unknown kinds and excessive lists', () => {
    for (const value of [
      null,
      {},
      [{ ...artifacts[0], unexpected: true }],
      [{ ...artifacts[0], title: ' ' }],
      [{ ...artifacts[0], title: 'x'.repeat(121) }],
      [{ ...artifacts[0], kind: 'video' }],
      Array(11).fill(artifacts[0]),
    ]) {
      expect(() => parseTaskCompletionArtifacts(value)).toThrow();
    }
  });
});

describe('canonical completion artifacts persistence', () => {
  const originalPath = process.env.AGLIT_USER_DATA_PATH;
  const originalLogs = process.env.AGLIT_SUPPRESS_STORAGE_LOGS;
  let root: string;
  let storage: FileStorageManager;
  let service: InstanceType<typeof TaskService>;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-completion-artifacts-'));
    process.env.AGLIT_USER_DATA_PATH = root;
    process.env.AGLIT_SUPPRESS_STORAGE_LOGS = '1';
    storage = new FileStorageManager();
    invalidateManagedResourcesSnapshotCache(storage);
    service = new TaskService(storage);
  });
  afterEach(async () => {
    invalidateManagedResourcesSnapshotCache(storage);
    await storage.dispose();
    if (originalPath === undefined) delete process.env.AGLIT_USER_DATA_PATH;
    else process.env.AGLIT_USER_DATA_PATH = originalPath;
    if (originalLogs === undefined) delete process.env.AGLIT_SUPPRESS_STORAGE_LOGS;
    else process.env.AGLIT_SUPPRESS_STORAGE_LOGS = originalLogs;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const create = () =>
    service.createTask({
      name: 'Verify completion results',
      status: 'draft',
      requestedByEmail: 'owner@example.test',
      workspaceId: 'artifact-test-workspace',
      trigger: [],
      sequence: {
        tool: {
          id: 'entry',
          type: 'call-tool',
          config: {
            toolId: 'p1_chat',
            employeeId: 'test-agent',
            arguments: { action: 'send_message', message: 'Verify results' },
          },
        },
      },
    } as any);

  it('retains two links and one image through canonical ticket lookup, reload and reopen', async () => {
    const task = await create();
    await service.updateTask(task.ticketId ?? task.id, {
      status: 'completed',
      completionArtifacts: [...artifacts],
    });
    const reloaded = new TaskService(storage);
    expect((await reloaded.getTaskForLifecycle(task.id))?.completionArtifacts).toEqual(artifacts);
    await reloaded.updateTask(task.id, { status: 'active' });
    expect((await reloaded.getTaskForLifecycle(task.id))?.completionArtifacts).toEqual(artifacts);
    await reloaded.updateTask(task.id, { completionArtifacts: [] });
    expect((await reloaded.getTaskForLifecycle(task.id))?.completionArtifacts).toEqual([]);
  });
  it('preserves completion without links and rejects invalid results before any mutation', async () => {
    const task = await create();
    const completed = await service.updateTask(task.id, { status: 'completed' });
    expect(completed.status).toBe('completed');
    expect(completed.completionArtifacts).toBeUndefined();
    await expect(
      service.updateTask(task.id, {
        status: 'active',
        completionArtifacts: [{ title: 'Unsafe', url: 'javascript:alert(1)', kind: 'link' }],
      })
    ).rejects.toThrow();
    expect((await service.getTaskForLifecycle(task.id))?.status).toBe('completed');
    expect((await service.getTaskForLifecycle(task.id))?.requestedByEmail).toBe(
      'owner@example.test'
    );
  });
});
