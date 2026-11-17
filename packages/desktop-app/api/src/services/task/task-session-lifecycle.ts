import { container } from 'tsyringe';
import type { FileStorageManager } from '../core/file-storage-manager';

export type TaskSessionLifecycle = {
  employee_id: string; session_id: string; turn_id: string; source: string;
  state: 'running' | 'awaiting_input' | 'completed' | 'failed' | 'stopped' | 'cancelled';
  started_at: number; updated_at: number;
};

export function taskSessionLifecycle<T>(action: 'get' | 'begin' | 'input' | 'set', input: {
  employeeId: string; sessionId: string; turnId?: string; source?: string;
  state?: string; requestId?: string; pending?: boolean; now?: number;
}): Promise<T> {
  return container.resolve<FileStorageManager>('StorageManager').taskRuntime<T>(
    `session.lifecycle.${action}`, input
  );
}
