import { SessionPausedAction } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { setSessionPendingApproval } from '../chat/chat-orchestrator-service';
import { FileStorageManager } from '../core/file-storage-manager';

export interface PendingApprovalEntry {
  toolExecutionId: string;
  agentId: string;
  toolName: string;
  toolDisplayName?: string;
  resolvedToolId: string;
  arguments: Record<string, any>;
  sessionId?: string;
  sessionPath?: string;
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  resolvedAt?: string;
  message?: string;
  streamId?: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  windowName?: string;
  appIcon?: string | null;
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
  // Track tool execution IDs that have active pollers waiting for resolution
  // When an active poller exists, approvePendingTool should NOT execute the tool
  // because the poller's caller (executeAgentTool) will handle execution
  private activePollers = new Set<string>();

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    this.loadFromStorage();
  }

  /**
   * Check if there's an active poller waiting for this tool execution
   * Used by approvePendingTool to avoid duplicate execution
   */
  hasActivePoller(toolExecutionId: string): boolean {
    return this.activePollers.has(toolExecutionId);
  }

  public resolvePendingApproval(
    toolExecutionId: string,
    resolution: { status: 'approved' | 'rejected'; resolvedAt?: string; message?: string }
  ): void {
    const entry = this.pendingApprovals.get(toolExecutionId);
    if (!entry) {
      console.warn(
        `⚠️ [ToolApprovalService] Attempted to resolve unknown approval: ${toolExecutionId}`
      );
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

    // Clear the pending approval status on the active session
    if (entry.sessionId) {
      setSessionPendingApproval(entry.sessionId, false);
    }

    const resolver = this.approvalResolvers.get(toolExecutionId);
    if (resolver) {
      resolver.resolve(resolvedEntry);
      this.approvalResolvers.delete(toolExecutionId);
    } else {
      console.log(`ℹ️ [ToolApprovalService] No active listener for approval: ${toolExecutionId}`);
    }
  }

  private async loadFromStorage(): Promise<void> {
    try {
      // Restore pending approvals from storage on startup
      // This allows approvals to persist across app restarts
      const keys = await this.storageManager.list(STORAGE_NAMESPACE);
      if (keys.length > 0) {
        let restoredCount = 0;
        let clearedCount = 0;
        for (const key of keys) {
          try {
            const entry = await this.storageManager.get<PendingApprovalEntry>(
              STORAGE_NAMESPACE,
              key
            );
            if (entry && entry.status === 'pending') {
              // Restore pending approvals so they can be approved after restart
              this.pendingApprovals.set(key, entry);
              restoredCount++;
            } else {
              // Clear resolved (approved/rejected) approvals
              await this.storageManager.delete(STORAGE_NAMESPACE, key);
              clearedCount++;
            }
          } catch (err) {
            console.warn(`⚠️ [ToolApprovalService] Failed to restore approval ${key}:`, err);
            await this.storageManager.delete(STORAGE_NAMESPACE, key);
            clearedCount++;
          }
        }
        if (restoredCount > 0) {
          console.log(
            `🔄 [ToolApprovalService] Restored ${restoredCount} pending approval(s) from storage`
          );
        }
        if (clearedCount > 0) {
          console.log(
            `🗑️ [ToolApprovalService] Cleared ${clearedCount} resolved/stale approval(s) from storage`
          );
        }
      }
      console.log('✅ [ToolApprovalService] Initialized approval state');
    } catch (error) {
      console.error(
        '❌ [ToolApprovalService] Failed to load approvals from storage:',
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
      abortSignal?: AbortSignal;
    } = {}
  ): Promise<{ status: 'approved' | 'rejected' | 'aborted'; entry?: PendingApprovalEntry }> {
    const { pollIntervalMs = 500 } = options;

    // Register as active poller so approvePendingTool knows not to execute
    this.activePollers.add(toolExecutionId);

    try {
      while (true) {
        // Check for abort signal
        if (options.abortSignal?.aborted) {
          return { status: 'aborted' };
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
            options.abortSignal.addEventListener(
              'abort',
              () => {
                clearTimeout(timeout);
                reject(new Error('Aborted'));
              },
              { once: true }
            );
          }
        }).catch(() => {
          // Aborted - will be handled in next iteration
        });
      }
    } finally {
      // Always unregister when done polling
      this.activePollers.delete(toolExecutionId);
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
      displayName: entry.toolDisplayName,
      resolvedId: entry.resolvedToolId,
      arguments: entry.arguments,
    },
    streamId: entry.streamId,
    appId: entry.appId,
    appName: entry.appName,
    windowId: entry.windowId,
    windowName: entry.windowName,
    appIcon: entry.appIcon,
    message: entry.message,
  };
}
