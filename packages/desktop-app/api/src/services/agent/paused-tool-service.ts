import fs from 'fs';
import path from 'path';
import type { ToolPresentation } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import { setSessionPendingApproval } from '../chat/chat-orchestrator-service';
import { FileStorageManager } from '../core/file-storage-manager';
import type { WindowRecordingService } from '../core/window/window-recording-service';

export type PausedActionType = 'tool' | 'manual';

export interface ManualActionChoice {
  id: string;
  label: string;
  payload?: Record<string, any>;
}

export interface PendingApprovalEntry {
  id: string;
  agentId: string;
  toolName: string;
  presentation: ToolPresentation;
  arguments: Record<string, any>;
  preview?: Record<string, unknown>;
  sessionId?: string;
  sessionPath?: string;
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  resolvedAt?: string;
  message?: string;
  /** LLM-generated user-facing approval prompt aligned with the tool reason */
  approvalRequest?: string;
  streamId?: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  tabId?: string;
  tabName?: string;
  windowName?: string;
  pausedType?: PausedActionType;
  manualActions?: ManualActionChoice[];
  chosenActionId?: string;
}

const STORAGE_NAMESPACE = 'tool-approvals';
const MAX_PENDING_APPROVAL_AGE_MS = 1000 * 60 * 60 * 72; // 72 hours

interface ApprovalResolver {
  resolve: (value: PendingApprovalEntry) => void;
  reject: (reason?: any) => void;
}

type ApprovalPollerKind = 'execution_owner' | 'dependency_waiter';

@singleton()
/**
 * PausedToolService
 *
 * Manages paused agent flows that require explicit user input:
 * - Tool approvals (standard allow/deny)
 * - User input requests (custom user actions like entering passwords, making choices, or approving risky steps)
 *
 * Entries are persisted on disk so they survive restarts, and resolution is signaled
 * to waiting callers via resolver callbacks.
 */
export class PausedToolService {
  private pendingApprovals = new Map<string, PendingApprovalEntry>();
  private approvalResolvers = new Map<string, ApprovalResolver>();
  // Track active waiters by approval id. Multiple waiters may exist for the same id.
  private activePollerCounts = new Map<string, number>();
  // Track only pollers that own execution of the originally-paused tool call.
  private executionOwnerPollerCounts = new Map<string, number>();
  // Promise that resolves when storage loading is complete
  private storageLoadedPromise: Promise<void>;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    this.storageLoadedPromise = this.loadFromStorage();
  }

  private normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private isValidPresentation(value: unknown): value is ToolPresentation {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    const record = value as Record<string, unknown>;
    const resolvedToolId = this.normalizeNonEmptyString(record.resolvedToolId);
    const displayName = this.normalizeNonEmptyString(record.displayName);
    if (!resolvedToolId || !displayName) {
      return false;
    }
    if (
      record.actionLabel !== undefined &&
      record.actionLabel !== null &&
      typeof record.actionLabel !== 'string'
    ) {
      return false;
    }
    if (record.appIcon !== undefined && record.appIcon !== null && typeof record.appIcon !== 'string') {
      return false;
    }
    if (record.appId !== undefined && record.appId !== null && typeof record.appId !== 'string') {
      return false;
    }
    return true;
  }

  private isValidPendingApprovalEntry(value: unknown): value is PendingApprovalEntry {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    const record = value as Record<string, unknown>;
    if (!this.normalizeNonEmptyString(record.id)) {
      return false;
    }
    if (!this.normalizeNonEmptyString(record.agentId)) {
      return false;
    }
    if (!this.normalizeNonEmptyString(record.toolName)) {
      return false;
    }
    if (!this.normalizeNonEmptyString(record.requestedAt)) {
      return false;
    }
    if (
      record.status !== 'pending' &&
      record.status !== 'approved' &&
      record.status !== 'rejected'
    ) {
      return false;
    }
    if (!this.isValidPresentation(record.presentation)) {
      return false;
    }
    if (!record.arguments || typeof record.arguments !== 'object' || Array.isArray(record.arguments)) {
      return false;
    }
    return true;
  }

  private syncSessionPendingApproval(sessionId?: string): void {
    if (!sessionId) {
      return;
    }
    const hasPending = Array.from(this.pendingApprovals.values()).some(
      entry => entry.sessionId === sessionId && entry.status === 'pending'
    );
    setSessionPendingApproval(sessionId, hasPending);
  }

  /**
   * Wait for storage to be loaded. Call this before operations that need
   * the full pending approvals list (like approve_all).
   */
  async ensureStorageLoaded(): Promise<void> {
    await this.storageLoadedPromise;
  }

  /**
   * Check if there's an active poller waiting for this tool execution
   * Used by approvePendingTool to avoid duplicate execution
   */
  hasActivePoller(toolExecutionId: string): boolean {
    return (this.activePollerCounts.get(toolExecutionId) ?? 0) > 0;
  }

  /**
   * Check if an active execution-owner poller exists for this tool execution.
   * If true, the approval requester will resume and execute the tool itself.
   */
  hasExecutionOwnerPoller(toolExecutionId: string): boolean {
    return (this.executionOwnerPollerCounts.get(toolExecutionId) ?? 0) > 0;
  }

  public resolvePendingApproval(
    toolExecutionId: string,
    resolution: {
      status: 'approved' | 'rejected';
      resolvedAt?: string;
      message?: string;
      chosenActionId?: string;
    }
  ): void {
    const entry = this.pendingApprovals.get(toolExecutionId);
    if (!entry) {
      console.warn(
        `⚠️ [PausedToolService] Attempted to resolve unknown approval: ${toolExecutionId}`
      );
      return;
    }

    const resolvedEntry = {
      ...entry,
      status: resolution.status,
      resolvedAt: resolution.resolvedAt ?? new Date().toISOString(),
      message: resolution.message,
      ...(resolution.chosenActionId ? { chosenActionId: resolution.chosenActionId } : {}),
    };
    this.pendingApprovals.set(toolExecutionId, resolvedEntry);
    this.saveToStorage(resolvedEntry);

    // Clear the pending approval status on the active session
    if (entry.sessionId) {
      this.syncSessionPendingApproval(entry.sessionId);
    }

    const resolver = this.approvalResolvers.get(toolExecutionId);
    if (resolver) {
      resolver.resolve(resolvedEntry);
      this.approvalResolvers.delete(toolExecutionId);
    } else {
      console.log(`ℹ️ [PausedToolService] No active listener for approval: ${toolExecutionId}`);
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
        const restoredSessions = new Set<string>();
        for (const key of keys) {
          try {
            const entry = await this.storageManager.get<unknown>(
              STORAGE_NAMESPACE,
              key
            );
            if (!this.isValidPendingApprovalEntry(entry)) {
              console.warn(`⚠️ [PausedToolService] Dropping invalid approval payload: ${key}`);
              await this.storageManager.delete(STORAGE_NAMESPACE, key);
              clearedCount++;
              continue;
            }
            if (entry && entry.status === 'pending' && this.shouldRestorePendingApproval(entry)) {
              // Restore pending approvals so they can be approved after restart
              this.pendingApprovals.set(key, entry);
              if (entry.sessionId) {
                restoredSessions.add(entry.sessionId);
              }
              restoredCount++;
            } else {
              // Clear resolved (approved/rejected) approvals
              await this.storageManager.delete(STORAGE_NAMESPACE, key);
              clearedCount++;
            }
          } catch (err) {
            console.warn(`⚠️ [PausedToolService] Failed to restore approval ${key}:`, err);
            await this.storageManager.delete(STORAGE_NAMESPACE, key);
            clearedCount++;
          }
        }
        for (const sessionId of restoredSessions) {
          this.syncSessionPendingApproval(sessionId);
        }
        if (restoredCount > 0) {
          console.log(
            `🔄 [PausedToolService] Restored ${restoredCount} pending approval(s) from storage`
          );
        }
        if (clearedCount > 0) {
          console.log(
            `🗑️ [PausedToolService] Cleared ${clearedCount} resolved/stale approval(s) from storage`
          );
        }
      }
      console.log('✅ [PausedToolService] Initialized approval state');
    } catch (error) {
      console.error('❌ [PausedToolService] Failed to load approvals from storage:', error);
    }
  }

  private shouldRestorePendingApproval(entry: PendingApprovalEntry): boolean {
    const requestedAtMs = Date.parse(entry.requestedAt || '');
    if (!Number.isFinite(requestedAtMs)) {
      return false;
    }

    if (Date.now() - requestedAtMs > MAX_PENDING_APPROVAL_AGE_MS) {
      return false;
    }

    const sessionPath = this.resolveSessionPath(entry);
    if (!sessionPath) {
      return false;
    }
    if (!fs.existsSync(sessionPath)) {
      return false;
    }

    const toolUseDir = path.join(sessionPath, 'tool-use');
    if (!fs.existsSync(toolUseDir)) {
      return true;
    }

    let matchingFiles: string[] = [];
    try {
      matchingFiles = fs
        .readdirSync(toolUseDir)
        .filter(fileName => fileName.endsWith('.json') && fileName.includes(`_${entry.id}`));
    } catch {
      return true;
    }

    if (matchingFiles.length === 0) {
      return true;
    }

    for (const fileName of matchingFiles) {
      const filePath = path.join(toolUseDir, fileName);
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (this.isResolvedApprovalRecord(parsed)) {
          return false;
        }
      } catch {
        // Keep restore permissive when evidence cannot be read.
      }
    }

    return true;
  }

  private resolveSessionPath(entry: PendingApprovalEntry): string | null {
    const explicitPath = typeof entry.sessionPath === 'string' ? entry.sessionPath.trim() : '';
    if (explicitPath) {
      return explicitPath;
    }
    if (!entry.agentId || !entry.sessionId) {
      return null;
    }
    if (typeof (this.storageManager as any).getFullFilePath !== 'function') {
      return null;
    }
    try {
      const resolvedPath = this.storageManager.getFullFilePath(
        ['agents', entry.agentId, 'sessions', entry.sessionId],
        { ensureParent: false }
      );
      return typeof resolvedPath === 'string' && resolvedPath.trim().length > 0
        ? resolvedPath
        : null;
    } catch {
      return null;
    }
  }

  private isResolvedApprovalRecord(record: Record<string, unknown>): boolean {
    const metadata =
      record.metadata && typeof record.metadata === 'object'
        ? (record.metadata as Record<string, unknown>)
        : null;
    const response =
      record.response && typeof record.response === 'object'
        ? (record.response as Record<string, unknown>)
        : null;

    const responseStatus =
      response && typeof response.status === 'string' ? response.status.toLowerCase() : null;
    if (responseStatus === 'pending_approval') {
      return false;
    }
    if (responseStatus) {
      return true;
    }

    const metadataStatus =
      metadata && typeof metadata.status === 'string' ? metadata.status.toLowerCase() : null;
    if (metadataStatus === 'pending') {
      return false;
    }
    if (metadataStatus === 'approved' || metadataStatus === 'rejected') {
      return true;
    }

    const approvalStatus =
      metadata && typeof metadata.approvalStatus === 'string'
        ? metadata.approvalStatus.toLowerCase()
        : null;
    if (approvalStatus === 'pending') {
      return false;
    }
    if (
      approvalStatus === 'approved' ||
      approvalStatus === 'rejected' ||
      approvalStatus === 'not_required'
    ) {
      return true;
    }

    if (
      metadata &&
      typeof metadata.completedAt === 'string' &&
      metadata.completedAt.trim().length > 0
    ) {
      return true;
    }

    if (response && (Array.isArray(response.content) || typeof response.isError === 'boolean')) {
      return true;
    }

    return false;
  }

  private async saveToStorage(entry: PendingApprovalEntry): Promise<void> {
    try {
      await this.storageManager.put(STORAGE_NAMESPACE, entry.id, entry);
    } catch (error) {
      console.error(`❌ [PausedToolService] Failed to save approval ${entry.id}:`, error);
    }
  }

  private async deleteFromStorage(toolExecutionId: string): Promise<void> {
    try {
      await this.storageManager.delete(STORAGE_NAMESPACE, toolExecutionId);
    } catch (error) {
      console.error(`❌ [PausedToolService] Failed to delete approval ${toolExecutionId}:`, error);
    }
  }

  registerPendingApproval(entry: PendingApprovalEntry): void {
    const approvalEntry: PendingApprovalEntry = {
      pausedType: entry.pausedType ?? 'tool',
      ...entry,
      status: entry.status ?? 'pending',
    };
    if (!this.isValidPendingApprovalEntry(approvalEntry as unknown)) {
      console.error('❌ [PausedToolService] Refusing to register invalid pending approval payload', {
        id: approvalEntry.id,
        toolName: approvalEntry.toolName,
      });
      return;
    }
    this.pendingApprovals.set(entry.id, approvalEntry);
    this.saveToStorage(approvalEntry);
    console.log(`📝 [PausedToolService] Registered pending approval:`, {
      id: entry.id.slice(0, 8),
      sessionId: entry.sessionId,
      toolName: entry.toolName,
      totalInMemory: this.pendingApprovals.size,
    });

    // Stop window recording streams when approval is pending to avoid unnecessary captures
    // Streams will restart when the tool executes after approval
    if (entry.sessionId) {
      this.syncSessionPendingApproval(entry.sessionId);
      this.stopStreamsForPendingApproval(entry.agentId, entry.sessionId);
    }
  }

  private stopStreamsForPendingApproval(agentId: string, sessionId: string): void {
    try {
      const { WindowRecordingService: WRS } = require('../core/window/window-recording-service');
      const windowRecordingService = container.resolve(WRS) as WindowRecordingService;
      windowRecordingService.stopCapturesForSession(sessionId).catch((error: Error) => {
        console.warn(
          `⚠️ [PausedToolService] Failed to stop streams for pending approval:`,
          error.message
        );
      });
      console.log(
        `🛑 [PausedToolService] Stopped window recording for pending approval (session=${sessionId})`
      );
    } catch (error) {
      // Silently ignore if service not available
    }
  }

  registerUserInputRequest(entry: PendingApprovalEntry): void {
    this.registerPendingApproval({
      ...entry,
      pausedType: 'manual',
    });
  }

  getPendingApproval(toolExecutionId: string): PendingApprovalEntry | undefined {
    return this.pendingApprovals.get(toolExecutionId);
  }

  consumePendingApproval(
    toolExecutionId: string,
    resolution?: {
      status: 'approved' | 'rejected';
      resolvedAt?: string;
      message?: string;
      chosenActionId?: string;
    }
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
    if (entry.sessionId) {
      this.syncSessionPendingApproval(entry.sessionId);
    }

    // Return the (potentially updated) entry
    return entry ? { ...entry, ...(resolution || {}) } : undefined;
  }

  listPendingApprovalsForSession(sessionId: string | undefined): PendingApprovalEntry[] {
    if (!sessionId) {
      return [];
    }
    const all = Array.from(this.pendingApprovals.values());
    const filtered = all.filter(
      entry => entry.sessionId === sessionId && entry.status === 'pending'
    );
    if (process.env.AGLIT_DEBUG_APPROVALS === '1') {
      const sampleSessionIds = all.slice(0, 20).map(entry => entry.sessionId);
      console.log(`🔍 [PausedToolService] listPendingApprovalsForSession(${sessionId}):`, {
        totalInMemory: all.length,
        matchingSession: filtered.length,
        sampleSessionIds,
        sampleCount: sampleSessionIds.length,
      });
    }
    return filtered;
  }

  /** Debug: list all pending approvals regardless of session */
  listAllPendingApprovals(): PendingApprovalEntry[] {
    return Array.from(this.pendingApprovals.values()).filter(entry => entry.status === 'pending');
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
   * Uses a resolver callback pattern to receive the actual resolution status,
   * avoiding race conditions where the entry might be consumed before polling sees it.
   *
   * @param toolExecutionId - The ID of the pending approval to wait for
   * @param options - Configuration options
   * @returns The resolved approval entry with actual status (approved/rejected/aborted)
   */
  async waitForApprovalResolution(
    toolExecutionId: string,
    options: {
      pollIntervalMs?: number;
      abortSignal?: AbortSignal;
      pollerKind?: ApprovalPollerKind;
    } = {}
  ): Promise<{ status: 'approved' | 'rejected' | 'aborted'; entry?: PendingApprovalEntry }> {
    const pollerKind = options.pollerKind ?? 'execution_owner';
    this.incrementPollerCount(this.activePollerCounts, toolExecutionId);
    if (pollerKind === 'execution_owner') {
      this.incrementPollerCount(this.executionOwnerPollerCounts, toolExecutionId);
    }

    try {
      // Check if already resolved (entry consumed before we started waiting)
      const existingEntry = this.pendingApprovals.get(toolExecutionId);
      if (!existingEntry) {
        // Entry was already consumed - this shouldn't normally happen, but treat as aborted
        console.warn(
          `⚠️ [PausedToolService] waitForApprovalResolution called for non-existent entry: ${toolExecutionId}`
        );
        return { status: 'aborted' };
      }

      // If already resolved (shouldn't happen normally), return immediately
      if (existingEntry.status === 'approved') {
        return { status: 'approved', entry: existingEntry };
      }
      if (existingEntry.status === 'rejected') {
        return { status: 'rejected', entry: existingEntry };
      }

      // Register a resolver to receive the actual resolution when it happens
      // This avoids the race condition where polling might miss the status change
      const resolutionPromise = new Promise<PendingApprovalEntry>((resolve, reject) => {
        this.approvalResolvers.set(toolExecutionId, { resolve, reject });

        // Handle abort signal
        if (options.abortSignal) {
          options.abortSignal.addEventListener(
            'abort',
            () => {
              this.approvalResolvers.delete(toolExecutionId);
              reject(new Error('Aborted'));
            },
            { once: true }
          );
        }
      });

      try {
        const resolvedEntry = await resolutionPromise;
        return {
          status: resolvedEntry.status as 'approved' | 'rejected',
          entry: resolvedEntry,
        };
      } catch (error) {
        // Aborted via signal
        return { status: 'aborted' };
      }
    } finally {
      // Always unregister when done
      this.decrementPollerCount(this.activePollerCounts, toolExecutionId);
      if (pollerKind === 'execution_owner') {
        this.decrementPollerCount(this.executionOwnerPollerCounts, toolExecutionId);
      }
      // Clean up resolver if still registered (e.g., on abort)
      this.approvalResolvers.delete(toolExecutionId);
    }
  }

  private incrementPollerCount(map: Map<string, number>, toolExecutionId: string): void {
    const current = map.get(toolExecutionId) ?? 0;
    map.set(toolExecutionId, current + 1);
  }

  private decrementPollerCount(map: Map<string, number>, toolExecutionId: string): void {
    const current = map.get(toolExecutionId) ?? 0;
    if (current <= 1) {
      map.delete(toolExecutionId);
      return;
    }
    map.set(toolExecutionId, current - 1);
  }
}
