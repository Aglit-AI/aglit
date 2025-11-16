import { SessionPausedAction } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';

export interface PendingApprovalEntry {
  toolExecutionId: string;
  agentId: string;
  toolName: string;
  resolvedToolId: string;
  arguments: Record<string, any>;
  sessionId?: string;
  sessionPath?: string;
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  resolvedAt?: string;
  message?: string;
}

const STORAGE_NAMESPACE = 'tool-approvals';

@singleton()
export class ToolApprovalService {
  private pendingApprovals = new Map<string, PendingApprovalEntry>();
  private loaded = false;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    this.loadFromStorage();
  }

  private async loadFromStorage(): Promise<void> {
    try {
      // Clear all stale approvals from storage on startup
      // SSE connections don't persist across restarts, so any approvals in storage are stale
      const keys = await this.storageManager.list(STORAGE_NAMESPACE);
      if (keys.length > 0) {
        console.log(
          `🗑️ [ToolApprovalService] Clearing ${keys.length} stale pending approvals from storage`
        );
        for (const key of keys) {
          await this.storageManager.delete(STORAGE_NAMESPACE, key);
        }
      }
      this.loaded = true;
      console.log('✅ [ToolApprovalService] Initialized with clean approval state');
    } catch (error) {
      console.error(
        '❌ [ToolApprovalService] Failed to clear stale approvals from storage:',
        error
      );
      this.loaded = true; // Mark as loaded even on error to prevent blocking
    }
  }

  private async saveToStorage(entry: PendingApprovalEntry): Promise<void> {
    try {
      await this.storageManager.put(STORAGE_NAMESPACE, entry.toolExecutionId, entry);
    } catch (error) {
      console.error(
        `❌ [ToolApprovalService] Failed to save approval ${entry.toolExecutionId}:`,
        error
      );
    }
  }

  private async deleteFromStorage(toolExecutionId: string): Promise<void> {
    try {
      await this.storageManager.delete(STORAGE_NAMESPACE, toolExecutionId);
    } catch (error) {
      console.error(
        `❌ [ToolApprovalService] Failed to delete approval ${toolExecutionId}:`,
        error
      );
    }
  }

  registerPendingApproval(entry: PendingApprovalEntry): void {
    const approvalEntry = {
      ...entry,
      status: entry.status ?? 'pending',
    };
    this.pendingApprovals.set(entry.toolExecutionId, approvalEntry);
    this.saveToStorage(approvalEntry);
  }

  getPendingApproval(toolExecutionId: string): PendingApprovalEntry | undefined {
    return this.pendingApprovals.get(toolExecutionId);
  }

  consumePendingApproval(
    toolExecutionId: string,
    resolution?: { status: 'approved' | 'rejected'; resolvedAt?: string; message?: string }
  ): PendingApprovalEntry | undefined {
    const entry = this.pendingApprovals.get(toolExecutionId);
    if (!entry) {
      return undefined;
    }

    this.pendingApprovals.delete(toolExecutionId);
    this.deleteFromStorage(toolExecutionId);

    if (!resolution) {
      return entry;
    }

    return {
      ...entry,
      status: resolution.status,
      resolvedAt: resolution.resolvedAt ?? new Date().toISOString(),
      message: resolution.message,
    };
  }

  listPendingApprovalsForSession(sessionId: string | undefined): PendingApprovalEntry[] {
    if (!sessionId) {
      return [];
    }
    return Array.from(this.pendingApprovals.values()).filter(
      entry => entry.sessionId === sessionId
    );
  }

  clearPendingApprovals(): void {
    // Delete all from storage
    for (const toolExecutionId of this.pendingApprovals.keys()) {
      this.deleteFromStorage(toolExecutionId);
    }
    this.pendingApprovals.clear();
  }
}

export function toSessionPausedAction(entry: PendingApprovalEntry): SessionPausedAction {
  return {
    id: entry.toolExecutionId,
    type: 'tool',
    status: entry.status,
    createdAt: new Date(entry.requestedAt),
    updatedAt: entry.resolvedAt ? new Date(entry.resolvedAt) : undefined,
    agentId: entry.agentId,
    sessionId: entry.sessionId,
    tool: {
      name: entry.toolName,
      resolvedId: entry.resolvedToolId,
      arguments: entry.arguments,
    },
    message: entry.message,
  };
}
