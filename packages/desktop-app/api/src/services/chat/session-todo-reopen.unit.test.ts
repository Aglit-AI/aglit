/// <reference types="jest" />
import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SessionTodoService } from './session-todo-service';

describe('SessionTodoService reopenTodo', () => {
  let root: string;
  let service: SessionTodoService;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-reopen-'));
    service = new SessionTodoService({
      getSessionPath: (agentId: string, sessionId: string) =>
        path.join(root, 'agents', agentId, 'sessions', sessionId),
    } as any);
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('requires and persists a reason while clearing resolved fields', async () => {
    const { item } = await service.addTodo('agent-1', 'session-1', 'Verify notification action');
    await service.markCancelled('agent-1', 'session-1', item.id, 'other', 'Initial cancellation');

    await expect(service.reopenTodo('agent-1', 'session-1', item.id, '  ')).rejects.toThrow(
      'reason is required'
    );
    const reopened = await service.reopenTodo(
      'agent-1',
      'session-1',
      item.id,
      'The device still reproduces the issue'
    );

    expect(reopened).toMatchObject({
      id: item.id,
      status: 'pending',
      reopenReason: 'The device still reproduces the issue',
    });
    expect(reopened?.cancelledReason).toBeUndefined();
    expect(reopened?.metadata?.reopenHistory).toEqual([
      expect.objectContaining({ reason: 'The device still reproduces the issue' }),
    ]);
  });
});
