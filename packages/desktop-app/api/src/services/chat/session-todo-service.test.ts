/// <reference types="jest" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { SessionTodoService } from './session-todo-service';

describe('SessionTodoService', () => {
  let tmpRoot: string;

  const createService = (): SessionTodoService => {
    const sessionManager = {
      getSessionPath: (agentId: string, sessionId: string) =>
        path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId),
    };
    return new SessionTodoService(sessionManager as any);
  };

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `session-todo-service-${Date.now()}-`));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('does not create a missing session directory when listing todos', async () => {
    const service = createService();
    const sessionDir = path.join(tmpRoot, 'agents', 'agent-1', 'sessions', 'missing-session');

    await expect(service.list('agent-1', 'missing-session')).resolves.toEqual([]);

    expect(fs.existsSync(sessionDir)).toBe(false);
  });

  it('freezes the first todo batch and preserves it through subsequent writes', async () => {
    const service = createService();
    const initial = await service.addTodos('agent-1', 'session-1', ['Accept first outcome', 'Accept second outcome']);
    await service.addTodos('agent-1', 'session-1', ['Later review step']);
    const filename = path.join(tmpRoot, 'agents', 'agent-1', 'sessions', 'session-1', 'todo-list.json');
    const persisted = JSON.parse(fs.readFileSync(filename, 'utf8'));
    expect(persisted.originalAcceptance.itemIds).toEqual(initial.addedItems.map(item => item.id));
    expect(persisted.items).toHaveLength(3);
    expect(persisted.canCaptureOriginal).toBeUndefined();
  });

  it('does not manufacture an original acceptance snapshot from a legacy mutable checklist', async () => {
    const service = createService();
    const directory = path.join(tmpRoot, 'agents', 'agent-1', 'sessions', 'legacy');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'todo-list.json'), JSON.stringify({ nextOrder: 1,
      items: [{ id: 'original-unknown', content: 'Historical work', type: 'todo', status: 'completed' }] }));
    await service.addTodos('agent-1', 'legacy', ['New step']);
    expect(JSON.parse(fs.readFileSync(path.join(directory, 'todo-list.json'), 'utf8')).originalAcceptance).toBeUndefined();
  });

  it('blocks finalization when a todo is still processing', async () => {
    const service = createService();
    const agentId = 'agent-1';
    const sessionId = 'session-1';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'todo-list.json'),
      JSON.stringify(
        {
          nextOrder: 1,
          items: [
            {
              id: 'todo-processing-1',
              content: 'Generate and save the final image',
              status: 'processing',
              type: 'todo',
              order: 0,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        },
        null,
        2
      ),
      'utf-8'
    );

    const result = await service.checkCanFinalize(agentId, sessionId);

    expect(result.canFinalize).toBe(false);
    expect(result.error).toContain('Cannot finalize');
    expect(result.unresolvedMessage).toContain('todo-processing-1');
  });
});
