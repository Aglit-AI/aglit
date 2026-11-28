import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inject, singleton } from 'tsyringe';
import { SessionTodoService as RuntimeTodoService } from '@aglit-ai/runtime-api/node/conversations/session-todo-store';
import { FileStorageManager } from '../core/file-storage-manager';
export type { TodoListSummary, TodoCompletionCheck } from '@aglit-ai/runtime-api/provider/session-todos';

type TodoWriteScope = { employeeId: string; sessionId: string };
type PendingTodoWrite = TodoWriteScope & { writeId: string };

export function countOpenWorkTodos(serialized: string): number {
  const list = JSON.parse(serialized) as { items?: Array<{ type?: string; status?: string }> } | null;
  if (!Array.isArray(list?.items)) throw new Error('Invalid todo list');
  return list.items.filter(item => item?.type === 'todo' &&
    (item.status === 'pending' || item.status === 'in_progress' || item.status === 'processing')).length;
}

function commitTodoCount(storage: FileStorageManager, write: PendingTodoWrite, openTodoCount: number, activityAt: number) {
  return storage.taskRuntime<boolean>('session.lifecycle.commitWorkTodoWrite', { ...write, openTodoCount, activityAt });
}

@singleton()
export class SessionTodoService extends RuntimeTodoService {
  private readonly activeTodoWrites: Set<string>;

  constructor(@inject('StorageManager') private readonly todoStorage: FileStorageManager) {
    const activeTodoWrites = new Set<string>();
    super(todoStorage, async (scope, serialized, write) => {
      const openTodoCount = countOpenWorkTodos(serialized);
      const pending = { ...scope, writeId: randomUUID() };
      const key = JSON.stringify([scope.employeeId, scope.sessionId]);
      activeTodoWrites.add(key);
      try {
        await todoStorage.taskRuntime('session.lifecycle.beginWorkTodoWrite', pending);
        await write();
        await commitTodoCount(todoStorage, pending, openTodoCount, Date.now()).catch(error => {
          console.warn('Could not index persisted chat todos; recovery is pending', error);
        });
      } finally {
        activeTodoWrites.delete(key);
      }
    });
    this.activeTodoWrites = activeTodoWrites;
  }

  async recoverTodoWrites(employeeId: string, afterSessionId: string, limit: number): Promise<string | null> {
    const pending = await this.todoStorage.taskRuntime<PendingTodoWrite[]>('session.lifecycle.pendingWorkTodoWrites', {
      employeeId, afterSessionId, limit,
    });
    for (const write of pending) {
      if (this.activeTodoWrites.has(JSON.stringify([write.employeeId, write.sessionId]))) continue;
      try {
        const todoPath = join(this.getSessionPath(write.employeeId, write.sessionId), 'todo-list.json');
        const serialized = await readFile(todoPath, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return '{"items":[]}';
        });
        await commitTodoCount(this.todoStorage, write, countOpenWorkTodos(serialized), 0);
      } catch (error) {
        console.warn('Could not recover chat todo index', error);
      }
    }
    return pending.length === limit ? pending.at(-1)?.sessionId ?? null : null;
  }
}
