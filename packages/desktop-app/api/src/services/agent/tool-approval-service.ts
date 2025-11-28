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

interface ApprovalResolver {
  resolve: (value: PendingApprovalEntry) => void;
  reject: (reason?: any) => void;
}

@singleton()
export class ToolApprovalService {
  private pendingApprovals = new Map<string, PendingApprovalEntry>();
  private approvalResolvers = new Map<string, ApprovalResolver>();

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    this.loadFromStorage();
  }

  public resolvePendingApproval(
    toolExecutionId: string,
    resolution: { status: 'approved' | 'rejected'; resolvedAt?: string; message?: string }
  ): void {
    const entry = this.pendingApprovals.get(toolExecutionId);
    if (!entry) {
      console.warn(`⚠️ [ToolApprovalService] Attempted to resolve unknown approval: ${toolExecutionId}`);
      return;
    }

    const resolvedEntry = {
      ...entry,
      status: resolution.status,
      resolvedAt: resolution.resolvedAt ?? new Date().toISOString(),
      message: resolution.message,
    };
    this.pendingApprovals.set(toolExecutionId, resolvedEntry);
    this.saveToStorage(resolvedEntry);

    const resolver = this.approvalResolvers.get(toolExecutionId);
    if (resolver) {
      resolver.resolve(resolvedEntry);
      this.approvalResolvers.delete(toolExecutionId);
    } else {
      console.log(`ℹ️ [ToolApprovalService] No active listener for approval: ${toolExecutionId}`);
    }
  }

  public async waitForApprovalResolution(
    toolExecutionId: string,
    options: { timeoutMs: number; agentId: string; toolName: string; args: Record<string, any>; sessionPath?: string; sessionId?: string; }
  ): Promise<PendingApprovalEntry> {
    const existingEntry = this.getPendingApproval(toolExecutionId);
    if (existingEntry && existingEntry.status !== 'pending') {
      return existingEntry; // Already resolved
    }

    return new Promise<PendingApprovalEntry>((resolve, reject) => {
      // Store the resolver functions
      this.approvalResolvers.set(toolExecutionId, { resolve, reject });

      const timeout = setTimeout(() => {
        this.approvalResolvers.delete(toolExecutionId);
        const timeoutEntry: PendingApprovalEntry = {
          toolExecutionId,
          agentId: options.agentId,
          toolName: options.toolName,
          resolvedToolId: options.toolName, // Fallback
          arguments: options.args,
          sessionId: options.sessionId,
          sessionPath: options.sessionPath,
          requestedAt: existingEntry?.requestedAt ?? new Date().toISOString(),
          status: 'rejected',
          resolvedAt: new Date().toISOString(),
          message: `Approval timed out after ${options.timeoutMs}ms`,
        };
        this.pendingApprovals.set(toolExecutionId, timeoutEntry);
        this.saveToStorage(timeoutEntry);
        reject(new Error(`Approval for tool '${options.toolName}' timed out.`));
      }, options.timeoutMs);

      // Override resolve/reject to clear timeout
      const originalResolve = resolve;
      const originalReject = reject;
      this.approvalResolvers.set(toolExecutionId, {
        resolve: (value: PendingApprovalEntry) => {
          clearTimeout(timeout);
          originalResolve(value);
        },
        reject: (reason?: any) => {
          clearTimeout(timeout);
          originalReject(reason);
        },
      });
    });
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
      console.log('✅ [ToolApprovalService] Initialized with clean approval state');
    } catch (error) {
      console.error(
        '❌ [ToolApprovalService] Failed to clear stale approvals from storage:',
        error
      );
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

    if (resolution) {
      this.resolvePendingApproval(toolExecutionId, resolution);
    }

    // After potential resolution, explicitly delete the entry
    this.pendingApprovals.delete(toolExecutionId);
    this.deleteFromStorage(toolExecutionId);

    // Return the (potentially updated) entry
    return entry ? { ...entry, ...(resolution || {}) } : undefined;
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

  /**
   * Wait for a pending approval to be resolved (approved or rejected).
   * Polls the approval status at the specified interval until resolved or timeout.
   *
   * @param toolExecutionId - The ID of the pending approval to wait for
   * @param options - Configuration options for polling
   * @returns The resolved approval entry, or undefined if not found or timed out
   */
  async waitForApprovalResolution(
    toolExecutionId: string,
    options: {
      pollIntervalMs?: number;
      timeoutMs?: number;
      abortSignal?: AbortSignal;
    } = {}
  ): Promise<{ status: 'approved' | 'rejected' | 'timeout' | 'aborted'; entry?: PendingApprovalEntry }> {
    const { pollIntervalMs = 500, timeoutMs = 300000 } = options; // Default: 500ms poll, 5min timeout
    const startTime = Date.now();

    while (true) {
      // Check for abort signal
      if (options.abortSignal?.aborted) {
        return { status: 'aborted' };
      }

      // Check timeout
      if (Date.now() - startTime > timeoutMs) {
        return { status: 'timeout' };
      }

      const entry = this.pendingApprovals.get(toolExecutionId);

      // If entry doesn't exist, it was consumed (approved/rejected)
      if (!entry) {
        // The entry was consumed by approve/reject handler
        return { status: 'approved' }; // Caller should check actual result from approve handler
      }

      // Check if status changed (shouldn't happen since we consume on resolution, but handle it)
      if (entry.status === 'approved') {
        return { status: 'approved', entry };
      }
      if (entry.status === 'rejected') {
        return { status: 'rejected', entry };
      }

      // Still pending - wait and poll again
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(resolve, pollIntervalMs);
        if (options.abortSignal) {
          options.abortSignal.addEventListener('abort', () => {
            clearTimeout(timeout);
            reject(new Error('Aborted'));
          }, { once: true });
        }
      }).catch(() => {
        // Aborted - will be handled in next iteration
      });
    }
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
