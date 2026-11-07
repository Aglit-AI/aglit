import { inject, singleton } from 'tsyringe';
import { SessionTodoService as RuntimeTodoService } from '@aglit-ai/runtime-api/node/conversations/session-todo-store';
import { FileStorageManager } from '../core/file-storage-manager';
export type { TodoListSummary, TodoCompletionCheck } from '@aglit-ai/runtime-api/provider/session-todos';

@singleton()
export class SessionTodoService extends RuntimeTodoService {
  constructor(@inject('StorageManager') storage: FileStorageManager) { super(storage); }
}
