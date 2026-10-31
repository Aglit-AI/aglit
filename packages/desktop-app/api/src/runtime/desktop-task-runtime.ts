import { inject, singleton } from 'tsyringe';
import { DurableTaskRuntimeStore as RuntimeTaskStore } from '@aglit-ai/runtime-api/node/tasks/durable-task-runtime-store';
import { FileStorageManager } from '../services/core/file-storage-manager';
export type * from '@aglit-ai/runtime-api/node/tasks/durable-task-runtime-store';

@singleton()
export class DurableTaskRuntimeStore extends RuntimeTaskStore {
  constructor(@inject(FileStorageManager) storage: FileStorageManager) {
    super(storage);
  }
}
