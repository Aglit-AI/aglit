import { TaskSlots } from '../services/task/task-slots';
import { inject, singleton } from 'tsyringe';
import { PausedToolService as RuntimePausedToolService, type PendingApprovalNotifier } from '@aglit-ai/runtime-api/node/approvals/paused-tool-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { setSessionPendingApproval, wasSessionFinalized } from '../services/chat/chat-orchestrator-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
export type * from '@aglit-ai/runtime-api/node/approvals/paused-tool-service';

@singleton()
export class PausedToolService extends RuntimePausedToolService {
  override waitForApprovalResolution(toolExecutionId: string, options: {abortSignal?: AbortSignal} = {}):
    ReturnType<RuntimePausedToolService['waitForApprovalResolution']> {
    const entry = this.getPendingApproval(toolExecutionId);
    // Register synchronously so a fast response cannot race an async slot read.
    const decision = super.waitForApprovalResolution(toolExecutionId, options);
    if (!entry?.sessionId || entry.status !== 'pending' || !TaskSlots.active) return decision;
    return TaskSlots.active.duringApproval(entry.sessionId, decision, options.abortSignal);
  }

  constructor(@inject('StorageManager') storage: FileStorageManager, notifier?: PendingApprovalNotifier) {
    super(storage, {
      setSessionPendingApproval,
      wasSessionFinalized,
      resolveSessionPath: options => resolveSessionPath(storage, options),
    }, notifier);
  }
}
