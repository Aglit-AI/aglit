import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { SessionTodoService as TodoRuntime } from '../../../provider/session-todos.cjs';
import type { HistoryStorage } from './history-runtime-bindings';
import { resolveSessionPath } from './session-path-resolver';
export type { TodoListSummary, TodoCompletionCheck } from '../../../provider/session-todos.cjs';

const todoChanges = new Set<(todoPath?: string) => void>();

/** Listeners receive the todo file that changed, so readers can invalidate one chat. */
export function subscribeSessionTodoChanges(listener: (todoPath?: string) => void): () => void {
  todoChanges.add(listener);
  return () => { todoChanges.delete(listener); };
}

/** Device-local persistence for the portable todo state machine. */
export class SessionTodoService extends TodoRuntime {
  constructor(
    private storage: Pick<HistoryStorage, 'userDataPath' | 'getFullFilePath'>,
    persist?: (scope: { employeeId: string; sessionId: string }, serialized: string, write: () => Promise<void>) => Promise<void>,
  ) {
    super({
      key: (employeeId, sessionId) => path.join(resolveSessionPath(storage, { employeeId, sessionId, ensureDirectory: false }), 'todo-list.json'),
      read: key => fs.promises.readFile(key, 'utf8'),
      readSync: key => fs.readFileSync(key, 'utf8'),
      write: async (key, serialized, scope) => {
        const write = async () => {
          await fs.promises.mkdir(path.dirname(key), { recursive: true });
          const temporaryPath = `${key}.${randomUUID()}.tmp`;
          try {
            await fs.promises.writeFile(temporaryPath, serialized, 'utf8');
            await fs.promises.rename(temporaryPath, key);
          } catch (error) {
            await fs.promises.rm(temporaryPath, { force: true }).catch(() => {});
            throw error;
          }
        };
        if (persist) await persist(scope, serialized, write);
        else await write();
        for (const listener of todoChanges) listener(key);
      },
    }, randomUUID);
  }
  getSessionPath(employeeId: string, sessionId: string): string {
    return resolveSessionPath(this.storage, { employeeId, sessionId, ensureDirectory: false });
  }
}
