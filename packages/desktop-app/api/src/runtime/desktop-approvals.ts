import { inject, singleton } from 'tsyringe';
import { PausedToolService as RuntimePausedToolService, type PendingApprovalNotifier } from '@aglit-ai/runtime-api/node/approvals/paused-tool-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { setSessionPendingApproval, wasSessionFinalized } from '../services/chat/chat-orchestrator-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
export type * from '@aglit-ai/runtime-api/node/approvals/paused-tool-service';

@singleton()
export class PausedToolService extends RuntimePausedToolService {
  constructor(@inject('StorageManager') storage: FileStorageManager, notifier?: PendingApprovalNotifier) {
    super(storage, {
      setSessionPendingApproval,
      wasSessionFinalized,
      resolveSessionPath: options => resolveSessionPath(storage, options),
    }, notifier);
  }
}
