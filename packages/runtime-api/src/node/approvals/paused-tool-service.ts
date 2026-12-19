import { replaceJsonFileDurably, replaceJsonFileDurablySync } from './native-mcp-durable-json';
import fs from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import type { SessionPausedAction, ToolPresentation, NativeUserInputRequest, NativeUserInputAnswers } from '@aglit-ai/types';
import { validateCodexUserInputRequest, validateCodexUserInputResponse } from '../../../provider/codex-adapter.cjs';
import { findOriginalApprovalRecord, isDeliveredClarificationRecord } from './original-approval-record';
import { readRecentSessionTimelineEntries } from '../conversations/session-timeline-log';
import { inspectDurableRecoveryApprovals, inspectRecoverySession, type NativeMcpRecoveryGate } from './native-mcp-recovery-gate';
import { inspectApprovalRecordStatus, fenceToolUseWrite, fenceToolUseWriteSync, withApprovalMutationFence } from './native-mcp-approval-projection';

export interface ApprovalStorage {
  get<T>(namespace: string, key: string): Promise<T | null>;
  put<T>(namespace: string, key: string, value: T): Promise<void>;
  delete(namespace: string, key: string): Promise<void>;
  list(namespace: string, prefix?: string): Promise<string[]>;
  getFullFilePath?(segments: string[], options?: { ensureDirectory?: boolean; ensureParent?: boolean }): string;
  getToolApprovalRecoveryStore(): import('./native-mcp-recovery-gate').RecoveryApprovalStore;
  readPendingRequests?<T>(targets: Array<{ employeeId: string; sessionId: string }>): Promise<T[]>;
}
export interface ApprovalRuntimeBindings {
  resolveSessionPath(options: { sessionId: string; employeeId?: string }): string;
  wasSessionFinalized(sessionId: string): boolean;
  setSessionPendingApproval(sessionId: string, pending: boolean, options: {
    pausedAction: SessionPausedAction | null;
    employeeId?: string | null;
    startTime?: number;
    lastActivity?: number;
    title?: string | null;
  }): boolean;
}

export type PausedActionType = 'tool' | 'manual';
/** Installed by the decision boundary, never read from tool arguments or reason text. */
export type ApprovalRejectionSource =
  | { kind: 'agent'; id: string; displayName: string }
  | { kind: 'system' };
export type ApprovalDecisionActor = {
  manager_employee_id: string;
  source_device_id: string;
  origin_session_id: string;
  request_id: string;
  original_requester_email: string;
  task_id: string;
  employee_id: string;
  target_device_id: string;
  target_employee_id: string;
  target_session_id: string;
  reason: string;
};

export interface ManualActionChoice {
  id: string;
  label: string;
  payload?: Record<string, any>;
}

export interface PendingApprovalEntry {
  id: string;
  employeeId: string;
  toolName: string;
  presentation: ToolPresentation;
  arguments: Record<string, any>;
  previewPayload?: Record<string, unknown>;
  preview?: Record<string, unknown>;
  sessionId?: string;
  sessionPath?: string;
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  decisionActor?: ApprovalDecisionActor;
  rejectionSource?: ApprovalRejectionSource;
  resolvedAt?: string;
  message?: string;
  /** LLM-generated user-facing approval prompt aligned with the tool reason */
  approvalRequest?: string;
  /** LLM-provided risk score for Intelligent Approval mode (0-100) */
  riskScore?: number;
  approvalImage?: string;
  approvalResource?: import('@aglit-ai/types').ApprovalResource;
  streamId?: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  tabId?: string;
  tabName?: string;
  windowName?: string;
  isRemoteSession?: boolean;
  pausedType?: PausedActionType;
  manualActions?: ManualActionChoice[];
  chosenActionId?: string;
  userInputRequest?: NativeUserInputRequest;
  userInputAnswers?: NativeUserInputAnswers;
  /** Set only by the authenticated answer boundary. */
  userInputAuthor?: import('@aglit-ai/types').RuntimeApi.MessageAuthor;
  /** Process owning the original paused execution; routing metadata, never authorization. */
  executionOwnerPid?: number;
}

export interface PendingApprovalNotifier {
  notifyPendingApproval(entry: PendingApprovalEntry): Promise<void>;
}

const STORAGE_NAMESPACE = 'tool-approvals';
// Startup cleanup refusals, keyed by approval id. A refusal is skipped on later starts
// only while its exact coverage inputs are unchanged; it never deletes or retires evidence.
const CLEANUP_REFUSAL_NAMESPACE = 'tool-approval-cleanup-refusals';
const COVERAGE_REFUSAL = 'Incomplete or protected approval deletion coverage';

interface CoverageStamp { ino: number; size: number; mtimeMs: number; ctimeMs: number }
interface CleanupCoverageFingerprint {
  version: 1;
  entrySha256: string;
  /** tool-use directory stamp taken before the scan; null when it did not exist. */
  directory: CoverageStamp | null;
  files: Array<{ filePath: string; stamp: CoverageStamp }>;
  refusedAt: string;
}
type DeleteFromStorageOutcome = 'deleted' | 'refused' | 'skipped' | 'failed';

const coverageStamp = (target: string): CoverageStamp | null => {
  try {
    const stat = fs.lstatSync(target);
    return { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};
const sameStamp = (left: CoverageStamp | null, right: CoverageStamp | null): boolean =>
  left === null || right === null ? left === right :
    left.ino === right.ino && left.size === right.size &&
    left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
const MAX_PENDING_APPROVAL_AGE_MS = 1000 * 60 * 60 * 72; // 72 hours
const RESOLVED_APPROVAL_TOMBSTONE_TTL_MS = 1000 * 60 * 5;

interface ApprovalResolver {
  resolve: (value: PendingApprovalEntry) => void;
  reject: (reason?: any) => void;
}

interface ExactIdToolUseRecord {
  filePath: string;
  record: Record<string, any>;
}

interface ExactIdToolUseResolution {
  records: ExactIdToolUseRecord[];
  terminal: ExactIdToolUseRecord | null;
}

/**
 * PausedToolService
 *
 * Manages paused agent flows that require explicit user input:
 * - Tool approvals (standard allow/deny)
 * - User input requests (custom user actions like entering passwords, making choices, or approving risky steps)
 *
 * Entries are persisted on disk so they survive restarts, and resolution is signaled
 * to waiting callers via local callbacks or the same durable tool-use decision across generations.
 */
export class PausedToolService {
  private pendingApprovals = new Map<string, PendingApprovalEntry>();
  // Tool-use and storage persistence finish asynchronously after approval. Keep a short-lived
  // tombstone so a duplicate request cannot resurrect the just-consumed pending record.
  private resolvedApprovalTombstones = new Map<string, number>();
  // A decision returns only to the original live tool call.
  private approvalResolvers = new Map<string, ApprovalResolver>();
  // Only the live original tool call may execute an approved action.
  private executionOwners = new Set<string>();
  private emailApprovalNotificationsSent = new Set<string>();
  // Promise that resolves when storage loading is complete
  private storageLoadedPromise: Promise<void>;

  constructor(
    private storageManager: ApprovalStorage,
    private bindings: ApprovalRuntimeBindings,
    private approvalNotifier?: PendingApprovalNotifier
  ) {
    this.storageLoadedPromise = this.loadFromStorage();
  }

  private normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  private isRetiredManualInteraction(entry: Pick<PendingApprovalEntry, 'pausedType' | 'arguments' | 'toolName'>) {
    return entry.pausedType === 'manual' && entry.toolName === 'p1_system' &&
      ['respond_to_user', 'request_clarification'].includes(entry.arguments?.action);
  }
  private isPendingApprovalExpired(
    entry: Pick<PendingApprovalEntry, 'requestedAt'> & { pausedType?: PausedActionType }
  ): boolean {
    if (entry.pausedType === 'manual') {
      return false;
    }
    const requestedAtMs = Date.parse(entry.requestedAt || '');
    return (
      !Number.isFinite(requestedAtMs) || Date.now() - requestedAtMs > MAX_PENDING_APPROVAL_AGE_MS
    );
  }
  private async mutateToolUseJson(
    toolUseFilePath: string,
    mutate: (current: Record<string, any>) => Record<string, any> | null | Promise<Record<string, any> | null>
  ): Promise<boolean> {
    return fenceToolUseWrite(toolUseFilePath, async () => {
      const current = JSON.parse(await fs.promises.readFile(toolUseFilePath, 'utf8'));
      if (!current || typeof current !== 'object' || Array.isArray(current)) {
        throw new Error('Unknown approval tool-use record');
      }
      const next = await mutate(current);
      if (!next) return false;
      await this.atomicWriteToolUseJsonUnlocked(toolUseFilePath, next);
      return true;
    });
  }

  private async atomicWriteToolUseJsonUnlocked(toolUseFilePath: string, value: Record<string, any>): Promise<void> {
    await replaceJsonFileDurably(toolUseFilePath, JSON.stringify(value, null, 2) + '\n');
  }
  private async clearExpiredApprovalState(
    toolExecutionId: string,
    sessionId?: string,
    expectedRequestedAt?: string
  ): Promise<void> {
    const existing = this.pendingApprovals.get(toolExecutionId);
    if (!existing || (sessionId !== undefined && existing.sessionId !== sessionId) ||
        (expectedRequestedAt !== undefined && existing.requestedAt !== expectedRequestedAt)) return;
    await this.deleteFromStorage(toolExecutionId, existing);
  }
  private async reconcileExpiredToolUseApproval(
    toolUseFilePath: string,
    _parsed: Record<string, any>,
    toolExecutionId: string,
    sessionId?: string
  ): Promise<void> {
    let expiredRecord: Record<string, any> | undefined;
    const changed = await this.mutateToolUseJson(toolUseFilePath, current => {
      const metadata = current.metadata && typeof current.metadata === 'object'
        ? current.metadata as Record<string, any> : {};
      const requestedAt = this.normalizeNonEmptyString(metadata.requestedAt) ??
        this.normalizeNonEmptyString(current.timestamp);
      const pending = current.response?.status === 'pending_approval' ||
        metadata.approvalStatus === 'pending';
      if (!pending || this.isResolvedApprovalRecord(current) || !requestedAt ||
          !this.isPendingApprovalExpired({ requestedAt }) ||
          this.hasPersistedApprovalResolution(path.dirname(path.dirname(toolUseFilePath)),
            toolExecutionId, requestedAt)) return null;
      const expiredAt = new Date().toISOString();
      expiredRecord = { ...current, metadata: {
      ...metadata,
      status: 'expired',
      approvalStatus: 'expired',
      isExecuting: false,
      expiredAt,
    }, response: {
      status: 'expired',
      error: 'Approval expired before it was resolved.',
      expiredAt,
    }};
      return expiredRecord;
    });
    if (changed && expiredRecord) {
      await this.cleanupResolvedApproval(toolExecutionId, sessionId, [
        { filePath: toolUseFilePath, record: expiredRecord },
      ]);
    }
  }

  private async cleanupResolvedApproval(
    toolExecutionId: string,
    sessionId: string | undefined,
    records: Array<{ filePath: string; record: Record<string, any> }>,
    expectedEntry?: PendingApprovalEntry,
    ownsFence = false
  ): Promise<void> {
    if (!records.length || records.length > 32) throw new Error('Unknown approval cleanup coverage');
    const sessionPath = path.dirname(path.dirname(records[0].filePath));
    const memorySnapshot = this.pendingApprovals.get(toolExecutionId);
    const memoryBytes = JSON.stringify(memorySnapshot);
    const cleanup = async () => {
      const expectedPaths = records.map(record => record.filePath).sort();
      const exactPaths = this.findToolUseFilesForExactExecutionId(toolExecutionId,
        sessionId ?? path.basename(sessionPath));
      if (new Set(expectedPaths).size !== expectedPaths.length ||
          JSON.stringify(exactPaths) !== JSON.stringify(expectedPaths)) {
        throw new Error('Incomplete exact-ID approval cleanup coverage');
      }
      if (JSON.stringify(this.pendingApprovals.get(toolExecutionId)) !== memoryBytes) return;
      let requestedAt: string | null = null;
      for (const expected of records) {
        if (path.dirname(expected.filePath) !== path.join(sessionPath, 'tool-use')) {
          throw new Error('Approval cleanup scope mismatch');
        }
        const current = JSON.parse(await fs.promises.readFile(expected.filePath, 'utf8'));
        if (JSON.stringify(current) !== JSON.stringify(expected.record) ||
            !this.isResolvedApprovalRecord(current)) return;
        const request = this.normalizeNonEmptyString(current.metadata?.requestedAt) ??
          this.normalizeNonEmptyString(current.timestamp);
        if (!request || (requestedAt !== null && request !== requestedAt)) {
          throw new Error('Unknown approval cleanup invocation');
        }
        requestedAt = request;
      }
      const entry = await this.storageManager.get<unknown>(STORAGE_NAMESPACE, toolExecutionId);
      if (JSON.stringify(this.pendingApprovals.get(toolExecutionId)) !== memoryBytes) return;
      if (JSON.stringify(this.findToolUseFilesForExactExecutionId(toolExecutionId,
          sessionId ?? path.basename(sessionPath))) !== JSON.stringify(expectedPaths)) {
        throw new Error('Changed exact-ID approval cleanup coverage');
      }
      // Durable reads yield: verify selected bytes again before consuming the request.
      for (const expected of records) {
        const current = JSON.parse(fs.readFileSync(expected.filePath, 'utf8'));
        if (JSON.stringify(current) !== JSON.stringify(expected.record) ||
            !this.isResolvedApprovalRecord(current)) {
          throw new Error('Changed exact-ID approval cleanup evidence');
        }
      }
      if (!this.isValidPendingApprovalEntry(entry) || entry.id !== toolExecutionId ||
          (expectedEntry && JSON.stringify(entry) !== JSON.stringify(expectedEntry)) ||
          entry.requestedAt !== requestedAt || this.resolveSessionPath(entry) !== sessionPath ||
          (sessionId !== undefined && entry.sessionId !== sessionId) ||
          (memorySnapshot && (memorySnapshot.requestedAt !== entry.requestedAt ||
            memorySnapshot.sessionId !== entry.sessionId))) {
        throw new Error('Unknown or changed durable approval cleanup owner');
      }
      // The enclosing fence owns this strict storage write; do not nest deleteFromStorage.
      await this.storageManager.delete(STORAGE_NAMESPACE, toolExecutionId);
      // A newly registered in-memory request may await this fence to persist itself.
      if (JSON.stringify(this.pendingApprovals.get(toolExecutionId)) !== memoryBytes) return;
      this.pendingApprovals.delete(toolExecutionId);
      this.resolvedApprovalTombstones.set(toolExecutionId, Date.now());
    };
    if (ownsFence) await cleanup();
    else await fenceToolUseWrite(records[0].filePath, cleanup);
    this.syncSessionPendingApproval(sessionId ?? memorySnapshot?.sessionId);
  }

  private pruneResolvedDuplicateSessionApprovals(sessionId: string): boolean {
    const pendingEntries = Array.from(this.pendingApprovals.values()).filter(
      entry => entry.sessionId === sessionId && entry.status === 'pending'
    );
    let pruned = false;
    for (const entry of pendingEntries) {
      const resolution = this.findExactIdToolUseResolution(entry.id, sessionId);
      if (!resolution?.terminal) {
        continue;
      }
      void this.reconcileExactIdToolUseDuplicates(entry.id, sessionId, resolution);
    }
    if (pruned) {
      const remaining = Array.from(this.pendingApprovals.values()).some(
        entry => entry.sessionId === sessionId && entry.status === 'pending'
      );
      if (!remaining) {
        this.bindings.setSessionPendingApproval(sessionId, false, { pausedAction: null });
      }
    }
    return pruned;
  }

  private pruneLegacyRespondToUserWaits(sessionId: string): boolean {
    const staleEntries = Array.from(this.pendingApprovals.values()).filter(
      entry =>
        entry.sessionId === sessionId &&
        entry.status === 'pending' &&
        this.isRetiredManualInteraction(entry)
    );
    for (const entry of staleEntries) {
      void this.deleteFromStorage(entry.id, entry);
    }
    return false; // Asynchronous cleanup is not a synchronous terminal observation.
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
    if (
      record.appIcon !== undefined &&
      record.appIcon !== null &&
      typeof record.appIcon !== 'string'
    ) {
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
    if (!this.normalizeNonEmptyString(record.employeeId)) {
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
    if (
      !record.arguments ||
      typeof record.arguments !== 'object' ||
      Array.isArray(record.arguments)
    ) {
      return false;
    }
    return true;
  }

  compareRequestOrder(left: PendingApprovalEntry, right: PendingApprovalEntry): number {
    const leftEnded = left.pausedType !== 'manual' && !this.hasExecutionOwner(left.id);
    const rightEnded = right.pausedType !== 'manual' && !this.hasExecutionOwner(right.id);
    return Number(leftEnded) - Number(rightEnded) ||
      Date.parse(left.requestedAt) - Date.parse(right.requestedAt);
  }

  // A previous Desktop can still own a live request while this one starts.
  // Only a confirmed process exit makes the historical tool nonblocking.
  // This never resolves the request or permits replay of its original action.
  private blocksProviderTurn(entry: PendingApprovalEntry): boolean {
    const pid = entry.executionOwnerPid;
    if (entry.pausedType !== 'tool' || entry.userInputRequest || this.hasExecutionOwner(entry.id) ||
        typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return true;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  }

  hasBlockingApprovalForTurn(sessionId: string): boolean {
    for (const entry of this.pendingApprovals.values()) {
      if (entry.sessionId === sessionId && entry.status === 'pending' && this.blocksProviderTurn(entry)) return true;
    }
    return false;
  }

  private firstSessionRequest(sessionId: string, blockingOnly = false): PendingApprovalEntry | null {
    const finalized = this.bindings.wasSessionFinalized(sessionId);
    let first: PendingApprovalEntry | null = null;
    for (const entry of this.pendingApprovals.values()) {
      if (entry.sessionId !== sessionId || entry.status !== 'pending') continue;
      if (blockingOnly && !this.blocksProviderTurn(entry)) continue;
      const manual = entry.pausedType === 'manual';
      if (finalized && !manual) continue;
      if (entry.userInputRequest && !this.hasExecutionOwner(entry.id)) continue;
      if (!first || this.compareRequestOrder(entry, first) < 0) first = entry;
    }
    return first;
  }

  private syncSessionPendingApproval(sessionId?: string): void {
    if (!sessionId) {
      return;
    }
    this.pruneFinalizedSessionApprovals(sessionId);
    // The invocation registry represents active holds. History still includes ended requests.
    const selected = this.firstSessionRequest(sessionId, true);
    const hasPending = selected !== null;
    this.bindings.setSessionPendingApproval(sessionId, hasPending, {
      pausedAction: selected ? this.toSessionPausedAction(selected) : null,
      employeeId: selected?.employeeId ?? null,
      startTime: selected ? Date.parse(selected.requestedAt) : undefined,
      lastActivity: selected ? Date.parse(selected.requestedAt) : undefined,
      title: selected?.presentation?.displayName ?? selected?.toolName ?? null,
    });
  }

  private toSessionPausedAction(entry: PendingApprovalEntry): SessionPausedAction {
    const createdAt = new Date(entry.requestedAt);
    const updatedAt =
      typeof entry.resolvedAt === 'string' && entry.resolvedAt.trim().length > 0
        ? new Date(entry.resolvedAt)
        : undefined;
    return {
      id: entry.id,
      type: entry.pausedType === 'manual' ? 'manual' : 'tool',
      ...(entry.pausedType !== 'manual' && entry.status === 'pending' && !this.hasExecutionOwner(entry.id)
        ? { executionDisconnected: true } : {}),
      status: entry.status,
      createdAt: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
      ...(updatedAt && !Number.isNaN(updatedAt.getTime()) ? { updatedAt } : {}),
      employeeId: entry.employeeId,
      ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
      ...(entry.streamId ? { streamId: entry.streamId } : {}),
      ...(entry.message ? { message: entry.message } : {}),
      ...(entry.userInputRequest ? { userInputRequest: entry.userInputRequest } : {}),
      ...(entry.approvalRequest ? { approvalRequest: entry.approvalRequest } : {}),
      ...(typeof entry.riskScore === 'number' ? { riskScore: entry.riskScore } : {}),
      ...(entry.approvalImage ? { approvalImage: entry.approvalImage } : {}),
      ...(entry.approvalResource ? { approvalResource: entry.approvalResource } : {}),
      ...(entry.appId ? { appId: entry.appId } : {}),
      ...(entry.appName ? { appName: entry.appName } : {}),
      ...(entry.windowId ? { windowId: entry.windowId } : {}),
      ...(entry.tabId ? { tabId: entry.tabId } : {}),
      ...(entry.windowName ? { windowName: entry.windowName } : {}),
      ...(entry.tabName ? { tabName: entry.tabName } : {}),
      ...(entry.presentation.appIcon ? { appIcon: entry.presentation.appIcon } : {}),
      ...(entry.pausedType === 'manual'
        ? {
            manualActions: entry.manualActions ?? [],
            ...(entry.chosenActionId ? { chosenActionId: entry.chosenActionId } : {}),
          }
        : {
            tool: {
              name: entry.toolName,
              presentation: entry.presentation,
              arguments: entry.arguments,
              metadata: {
                ...(entry.previewPayload
                  ? { previewPayload: entry.previewPayload }
                  : entry.preview
                    ? { previewPayload: entry.preview }
                    : {}),
              },
            },
          }),
    };
  }

  /**
   * Wait for storage to be loaded. Call this before operations that need
   * the full pending approvals list (like approve_all).
   */
  async ensureStorageLoaded(): Promise<void> {
    await this.storageLoadedPromise;
  }

  private refreshApprovalProjection(entry: PendingApprovalEntry): void {
    try {
      this.syncSessionPendingApproval(entry.sessionId);
    } catch (error) {
      console.warn(`[PausedToolService] Could not refresh session approval status for ${entry.id}:`, error);
    }
  }

  /** A persisted PID alone cannot authorize replay of a disconnected tool call. */
  hasExecutionOwner(toolExecutionId: string): boolean {
    return this.executionOwners.has(toolExecutionId);
  }

  /**
   * Only an active tool waiter would be lost by replacing this process.
   * `askedWithinMs` counts only requests made that recently, so one request
   * nobody answers cannot hold an update restart for days.
   */
  hasLiveToolApproval(askedWithinMs?: number): boolean {
    return this.liveToolApprovals(askedWithinMs).length > 0;
  }

  /** Live tool waits older than `askedAtLeastMsAgo`: an update restart disconnects them. */
  overdueLiveToolApprovals(askedAtLeastMsAgo: number): Array<{ id: string; sessionId?: string; toolName: string; requestedAt: string }> {
    const recent = new Set(this.liveToolApprovals(askedAtLeastMsAgo).map(entry => entry.id));
    return this.liveToolApprovals().filter(entry => !recent.has(entry.id))
      .map(entry => ({ id: entry.id, sessionId: entry.sessionId, toolName: entry.toolName, requestedAt: entry.requestedAt }));
  }

  private liveToolApprovals(askedWithinMs?: number): PendingApprovalEntry[] {
    const live: PendingApprovalEntry[] = [];
    for (const id of this.executionOwners) {
      const entry = this.pendingApprovals.get(id);
      if (entry?.status !== 'pending' || entry.pausedType === 'manual' || entry.userInputRequest) continue;
      if (askedWithinMs !== undefined) {
        // An unreadable request time counts as recent: never drop a wait on bad data.
        const askedAt = Date.parse(entry.requestedAt || '');
        if (Number.isFinite(askedAt) && Date.now() - askedAt > askedWithinMs) continue;
      }
      live.push(entry);
    }
    return live;
  }

  public resolvePendingApproval(
    toolExecutionId: string,
    resolution: {
      status: 'approved' | 'rejected';
      resolvedAt?: string;
      message?: string;
      chosenActionId?: string;
      userInputAnswers?: NativeUserInputAnswers;
      userInputAuthor?: import('@aglit-ai/types').RuntimeApi.MessageAuthor;
      decisionActor?: ApprovalDecisionActor;
      rejectionSource?: ApprovalRejectionSource;
    }
  ): void {
    const entry = this.pendingApprovals.get(toolExecutionId);
    if (!entry) {
      console.warn(
        `⚠️ [PausedToolService] Attempted to resolve unknown approval: ${toolExecutionId}`
      );
      return;
    }

    if (entry.userInputRequest) {
      if (resolution.status === 'approved') {
        if (!this.hasExecutionOwner(toolExecutionId)) throw new Error('The original native question is no longer waiting');
        validateCodexUserInputResponse(entry.userInputRequest, { answers: resolution.userInputAnswers });
      }
    }

    const resolvedEntry = {
      ...entry,
      status: resolution.status,
      resolvedAt: resolution.resolvedAt ?? new Date().toISOString(),
      message: resolution.message,
      ...(resolution.decisionActor ? { decisionActor: resolution.decisionActor } : {}),
      ...(resolution.rejectionSource ? { rejectionSource: resolution.rejectionSource } : {}),
      ...(resolution.chosenActionId ? { chosenActionId: resolution.chosenActionId } : {}),
      ...(entry.userInputRequest && resolution.userInputAnswers ? { userInputAnswers: resolution.userInputAnswers } : {}),
      ...(entry.userInputRequest && resolution.userInputAuthor ? { userInputAuthor: resolution.userInputAuthor } : {}),
    };
    // Manager decisions must be attributable on the original durable execution before
    // any live caller can observe the terminal transition. Fail closed if unavailable.
    // Answers belong only to the live native RPC. Never persist secret values in audit/storage.
    const { userInputAnswers: _answers, ...durableEntry } = resolvedEntry;
    this.persistToolUseApprovalResolution(durableEntry, true);
    this.pendingApprovals.set(toolExecutionId, durableEntry);
    this.saveToStorage(durableEntry);
    const resolver = this.approvalResolvers.get(toolExecutionId);
    if (resolver) {
      this.approvalResolvers.delete(toolExecutionId);
      resolver.resolve(resolvedEntry);
    }
    this.refreshApprovalProjection(entry);
  }

  private persistToolUseApprovalResolution(
    entry: PendingApprovalEntry,
    requireRecord = false
  ): void {
    if (requireRecord) {
      let canonicalSessionPath: string | null = null;
      try {
        if (entry.sessionId && typeof this.storageManager.getFullFilePath === 'function') {
          canonicalSessionPath = this.bindings.resolveSessionPath({
            sessionId: entry.sessionId, employeeId: entry.employeeId,
          });
        }
      } catch {
        throw new Error('Manager decision requires the original approval execution record.');
      }
      const pending = this.pendingApprovals.get(entry.id);
      const recoverDeliveredQuestion = pending?.status === 'pending' && pending.pausedType === 'manual' &&
        pending.employeeId === entry.employeeId && pending.sessionId === entry.sessionId &&
        pending.requestedAt === entry.requestedAt && isDeepStrictEqual(pending.arguments, entry.arguments);
      const original = findOriginalApprovalRecord(entry, canonicalSessionPath) ??
        (recoverDeliveredQuestion ? findOriginalApprovalRecord(entry, canonicalSessionPath, true) : null);
      if (!original) throw new Error('Manager decision requires the original approval execution record.');
      // Revalidate the original bytes under the existing write fence below. Preserve all
      // existing identity, lifecycle and attribution checks before releasing any waiter.
      this.persistToolUseApprovalResolutionAtPath(entry, original.filePath, true);
      return;
    }
    const sessionPath = this.resolveSessionPath(entry);
    if (!sessionPath) {
      if (requireRecord)
        throw new Error('Manager decision requires the original approval execution record.');
      return;
    }
    const toolUseDir = path.join(sessionPath, 'tool-use');
    let matchingFileName: string | undefined;
    try {
      const matchingFileNames = fs
        .readdirSync(toolUseDir)
        .filter(fileName => fileName.endsWith(`_${entry.id}.json`));
      if (matchingFileNames.length > 1) {
        throw new Error('The original approval execution record is ambiguous.');
      }
      matchingFileName = matchingFileNames[0];
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        if (requireRecord)
          throw new Error('Manager decision requires the original approval execution record.');
        return;
      }
      throw error;
    }
    if (!matchingFileName) {
      if (requireRecord)
        throw new Error('Manager decision requires the original approval execution record.');
      return;
    }
    const toolUseFilePath = path.join(toolUseDir, matchingFileName);

    this.persistToolUseApprovalResolutionAtPath(entry, toolUseFilePath, requireRecord);
  }

  private persistToolUseApprovalResolutionAtPath(
    entry: PendingApprovalEntry,
    toolUseFilePath: string,
    requireRecord: boolean
  ): void {

    fenceToolUseWriteSync(toolUseFilePath, () => {
    const raw = fs.readFileSync(toolUseFilePath, 'utf8');
    let parsed = JSON.parse(raw) as Record<string, any>;
    if (requireRecord && isDeliveredClarificationRecord(entry, parsed)) {
      // Repair only this delivered manual question under the same write fence
      // as its real decision. Preserve the original request, result and identity.
      parsed = { ...parsed, metadata: { ...parsed.metadata, ...entry, status: 'pending' },
        response: { ...parsed.response, status: 'pending_approval', approvalRequired: true } };
      delete parsed.metadata.completedAt;
      delete parsed.metadata.resolvedAt;
      delete parsed.metadata.decisionActor;
    }
    if (
      requireRecord &&
      !this.approvalRecordIsPending(entry, parsed)
    )
      throw new Error('The original approval execution is resolved or has mismatched ownership.');
    const resolvedAt = entry.resolvedAt ?? new Date().toISOString();
    const metadata =
      parsed.metadata && typeof parsed.metadata === 'object'
        ? (parsed.metadata as Record<string, any>)
        : {};
    parsed.metadata = {
      ...metadata,
      status: entry.status,
      approvalStatus: entry.status,
      ...(entry.decisionActor ? { approvalDecisionActor: entry.decisionActor } : {}),
      ...(entry.rejectionSource ? { rejectionSource: entry.rejectionSource } : {}),
      ...(entry.chosenActionId ? { chosenActionId: entry.chosenActionId } : {}),
      isExecuting: !entry.userInputRequest && entry.status === 'approved' && this.hasExecutionOwner(entry.id),
      resolvedAt,
    };
    parsed.response = {
      ...(parsed.response && typeof parsed.response === 'object' ? parsed.response : {}),
      status: entry.status,
      resolvedAt,
      ...(entry.message ? { message: entry.message } : {}),
    };
    replaceJsonFileDurablySync(toolUseFilePath, JSON.stringify(parsed, null, 2) + '\n');
    });
  }

  private async loadFromStorage(): Promise<void> {
    try {
      // Restore pending approvals from storage on startup
      // This allows approvals to persist across app restarts
      const keys = await this.storageManager.list(STORAGE_NAMESPACE);
      if (keys.length > 0) {
        let restoredCount = 0;
        let clearedCount = 0;
        let skippedRefusalCount = 0;
        let refusedCount = 0;
        const restoredSessions = new Set<string>();
        for (const key of keys) {
          try {
            const entry = await this.storageManager.get<unknown>(STORAGE_NAMESPACE, key);
            if (!this.isValidPendingApprovalEntry(entry)) {
              // Invalid durable evidence cannot be pruned into an apparent clear snapshot.
              console.warn(`⚠️ [PausedToolService] Retaining unknown approval payload: ${key}`);
              continue;
            }
            // Persisted question data cannot recreate the original native RPC waiter.
            if (entry.userInputRequest && !this.hasExecutionOwner(entry.id)) continue;
            // Old manual interactions are history only; never recreate an executable waiter.
            if (this.isRetiredManualInteraction(entry)) continue;
            if (
              entry &&
              entry.status === 'pending' &&
              this.shouldRestorePendingApproval(entry) &&
              !this.isSessionPersistedFinalized(
                entry.sessionId,
                this.resolveSessionPath(entry),
                entry.requestedAt
              )
            ) {
              // Restore pending approvals so they can be approved after restart
              this.pendingApprovals.set(key, entry);
              if (entry.sessionId) {
                restoredSessions.add(entry.sessionId);
              }
              restoredCount++;
            } else {
              // Clear resolved (approved/rejected) approvals
              const outcome = await this.deleteFromStorage(key, entry, { skipUnchangedRefusal: true });
              if (outcome === 'deleted') clearedCount++;
              else if (outcome === 'skipped') skippedRefusalCount++;
              else if (outcome === 'refused') refusedCount++;
            }
          } catch (err) {
            console.warn(`⚠️ [PausedToolService] Failed to restore approval ${key}:`, err);
            // A failed read/restore is unknown, never authorization to remove evidence.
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
        if (refusedCount > 0 || skippedRefusalCount > 0) {
          console.warn(
            `⚠️ [PausedToolService] Retained ${refusedCount + skippedRefusalCount} approval(s) with ` +
            `incomplete or protected deletion coverage (${refusedCount} newly refused, ` +
            `${skippedRefusalCount} unchanged since an earlier refusal)`
          );
        }
      }
      console.log('✅ [PausedToolService] Initialized approval state');
    } catch (error) {
      console.error('❌ [PausedToolService] Failed to load approvals from storage:', error);
    }
  }

  private shouldRestorePendingApproval(entry: PendingApprovalEntry): boolean {
    if (this.isRetiredManualInteraction(entry)) return false;
    if (entry.userInputRequest && !this.hasExecutionOwner(entry.id)) return false;
    if (this.isPendingApprovalExpired(entry)) {
      return false;
    }

    const sessionPath = this.resolveSessionPath(entry);
    if (!sessionPath) {
      return false;
    }
    if (!fs.existsSync(sessionPath)) {
      return false;
    }
    if (this.hasPersistedApprovalResolution(sessionPath, entry.id, entry.requestedAt)) {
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
        .filter(fileName => fileName.endsWith(`_${entry.id}.json`));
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

  private hasPersistedApprovalResolution(
    sessionPath: string,
    toolExecutionId: string,
    requestedAt?: string
  ): boolean {
    const requestedAtMs = requestedAt ? Date.parse(requestedAt) : NaN;
    return (
      readRecentSessionTimelineEntries(sessionPath, {
        limit: 1,
        roles: ['tool'],
        predicate: entry => {
          const entryId =
            this.normalizeNonEmptyString(entry.tool_use_id) ??
            this.normalizeNonEmptyString(entry.toolUseId);
          if (entryId !== toolExecutionId) {
            return false;
          }
          const entryAtMs = Date.parse(entry.timestamp);
          if (
            Number.isFinite(requestedAtMs) &&
            Number.isFinite(entryAtMs) &&
            entryAtMs < requestedAtMs
          ) {
            return false;
          }
          const metadata =
            entry.metadata && typeof entry.metadata === 'object'
              ? (entry.metadata as Record<string, unknown>)
              : null;
          const approvalStatus = this.normalizeNonEmptyString(
            metadata?.approvalStatus
          )?.toLowerCase();
          return approvalStatus === 'approved' || approvalStatus === 'rejected';
        },
      }).length > 0
    );
  }

  private resolveSessionPath(entry: PendingApprovalEntry): string | null {
    const explicitPath = typeof entry.sessionPath === 'string' ? entry.sessionPath.trim() : '';
    if (explicitPath) {
      return explicitPath;
    }
    if (!entry.employeeId || !entry.sessionId) {
      return null;
    }
    if (typeof (this.storageManager as any).getFullFilePath !== 'function') {
      return null;
    }
    try {
      const resolvedPath = this.bindings.resolveSessionPath({ sessionId: entry.sessionId, employeeId: entry.employeeId });
      return typeof resolvedPath === 'string' && resolvedPath.trim().length > 0
        ? resolvedPath
        : null;
    } catch {
      return null;
    }
  }

  private isResolvedApprovalRecord(record: Record<string, unknown>): boolean {
    const evidence = inspectApprovalRecordStatus(record);
    if (evidence === 'unknown' || evidence === 'pending' || evidence === 'running') return false;
    if (evidence === 'settled') return true;
    const metadata = record.metadata as Record<string, unknown> | undefined;
    const response = record.response as Record<string, unknown> | undefined;
    return (typeof metadata?.completedAt === 'string' && metadata.completedAt.trim().length > 0) ||
      !!(response && (Array.isArray(response.content) || typeof response.isError === 'boolean'));
  }

  private findExactIdToolUseResolution(
    toolExecutionId: string,
    sessionId?: string,
    employeeId?: string
  ): ExactIdToolUseResolution | null {
    const filePaths = this.findToolUseFilesForExactExecutionId(toolExecutionId, sessionId, employeeId);
    if (filePaths.length === 0 || filePaths.length > 32) {
      return null;
    }
    const records: ExactIdToolUseRecord[] = [];
    for (const filePath of filePaths) {
      try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) return null;
        const record = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, any>;
        if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
        if (employeeId && record.metadata?.employeeId !== employeeId) return null;
        records.push({ filePath, record });
      } catch {
        // Never silently drop unreadable exact-ID evidence from cleanup coverage.
        return null;
      }
    }
    if (records.length === 0) {
      return null;
    }
    const terminal = [...records]
      .reverse()
      .find(({ record }) => this.isResolvedApprovalRecord(record));
    // A settled sibling never authorizes consuming protected or unknown evidence.
    return { records, terminal: records.every(({ record }) =>
      this.isResolvedApprovalRecord(record)) ? terminal ?? null : null };
  }

  private async reconcileExactIdToolUseDuplicates(
    toolExecutionId: string,
    sessionId: string | undefined,
    resolution: ExactIdToolUseResolution
  ): Promise<void> {
    const terminal = resolution.terminal;
    if (!terminal) return;
    if (resolution.records.length > 32) throw new Error('Unknown approval cleanup coverage');
    const expectedRecords = new Map(resolution.records.map(record => [record.filePath, record]));
    expectedRecords.set(terminal.filePath, terminal);
    let changedSnapshot = false;
    for (const sibling of resolution.records) {
      if (sibling.filePath === terminal.filePath) continue;
      await this.mutateToolUseJson(sibling.filePath, async current => {
        const terminalRecord = JSON.parse(await fs.promises.readFile(terminal.filePath, 'utf8'));
        if (JSON.stringify(terminalRecord) !== JSON.stringify(terminal.record) ||
            JSON.stringify(current) !== JSON.stringify(sibling.record)) {
          changedSnapshot = true;
          return null;
        }
        if (!this.isResolvedApprovalRecord(terminalRecord)) {
          changedSnapshot = true;
          return null;
        }
        if (this.isResolvedApprovalRecord(current)) return null;
        const terminalMetadata = terminalRecord.metadata && typeof terminalRecord.metadata === 'object'
          ? terminalRecord.metadata as Record<string, any> : {};
        const terminalResponse = terminalRecord.response;
        const terminalStatus = this.normalizeNonEmptyString(terminalMetadata.status) ??
          this.normalizeNonEmptyString(terminalResponse?.status) ?? 'completed';
        const terminalApprovalStatus = this.normalizeNonEmptyString(terminalMetadata.approvalStatus) ??
          (terminalStatus === 'rejected' || terminalStatus === 'expired' ? terminalStatus : 'approved');
        const siblingMetadata = current.metadata && typeof current.metadata === 'object'
          ? current.metadata as Record<string, any> : {};
        const reconciled = {
          ...current, response: terminalResponse, isError: terminalRecord.isError === true,
          metadata: {
            ...siblingMetadata, status: terminalStatus, approvalStatus: terminalApprovalStatus,
            isExecuting: false,
            ...(this.normalizeNonEmptyString(terminalMetadata.completedAt)
              ? { completedAt: terminalMetadata.completedAt } : {}),
            ...(this.normalizeNonEmptyString(terminalMetadata.resolvedAt)
              ? { resolvedAt: terminalMetadata.resolvedAt } : {}),
            resolutionSourceToolUseFile: path.basename(terminal.filePath),
          },
        };
        expectedRecords.set(sibling.filePath, { filePath: sibling.filePath, record: reconciled });
        return reconciled;
      });
    }
    // A changed sibling/decision must be re-evaluated, not consumed from a stale resolution.
    if (changedSnapshot) return;
    // Bind cleanup to the bytes inspected/produced above, never to a later replacement.
    await this.cleanupResolvedApproval(toolExecutionId, sessionId, [...expectedRecords.values()]);
  }

  private hasPersistedRespondToUser(sessionPath: string, afterRequestedAt?: string): boolean {
    const toolUseDir = path.join(sessionPath, 'tool-use');
    if (!fs.existsSync(toolUseDir)) {
      return false;
    }

    let fileNames: string[] = [];
    try {
      fileNames = fs
        .readdirSync(toolUseDir)
        .filter(fileName => fileName.endsWith('.json'))
        .sort()
        .slice(-80);
    } catch {
      return false;
    }

    for (let index = fileNames.length - 1; index >= 0; index -= 1) {
      const filePath = path.join(toolUseDir, fileNames[index]);
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
        const request =
          parsed.request && typeof parsed.request === 'object'
            ? (parsed.request as Record<string, unknown>)
            : null;
        const metadata =
          parsed.metadata && typeof parsed.metadata === 'object'
            ? (parsed.metadata as Record<string, unknown>)
            : null;
        const requestToolName =
          typeof request?.toolName === 'string'
            ? request.toolName
            : typeof request?.tool_name === 'string'
              ? request.tool_name
              : null;
        const requestArguments =
          request?.arguments && typeof request.arguments === 'object'
            ? (request.arguments as Record<string, unknown>)
            : null;
        if (requestToolName !== 'p1_system') {
          continue;
        }
        if (requestArguments?.action !== 'respond_to_user') {
          continue;
        }
        if (parsed.isError === true) {
          return false;
        }
        if (metadata?.status === 'completed' || typeof metadata?.completedAt === 'string') {
          if (afterRequestedAt) {
            const requestedAtMs = Date.parse(afterRequestedAt);
            const completedAtCandidate =
              typeof metadata?.completedAt === 'string'
                ? metadata.completedAt
                : typeof parsed.timestamp === 'string'
                  ? parsed.timestamp
                  : null;
            const completedAtMs = completedAtCandidate ? Date.parse(completedAtCandidate) : NaN;
            if (
              Number.isFinite(requestedAtMs) &&
              Number.isFinite(completedAtMs) &&
              completedAtMs < requestedAtMs
            ) {
              continue;
            }
          }
          return true;
        }
      } catch {
        continue;
      }
    }

    return false;
  }

  private hasPersistedCompletedTurn(sessionPath: string, afterRequestedAt?: string): boolean {
    const sessionConfigPath = path.join(sessionPath, 'session-config.json');
    if (!fs.existsSync(sessionConfigPath)) {
      return false;
    }

    try {
      const sessionConfig = JSON.parse(fs.readFileSync(sessionConfigPath, 'utf8')) as Record<
        string,
        unknown
      >;
      if (
        sessionConfig.awaitingUserMessage !== true ||
        typeof sessionConfig.respondedAt !== 'string'
      ) {
        return false;
      }

      const respondedAtMs = Date.parse(sessionConfig.respondedAt);
      if (!Number.isFinite(respondedAtMs)) {
        return false;
      }
      if (!afterRequestedAt) {
        return true;
      }

      const requestedAtMs = Date.parse(afterRequestedAt);
      return !Number.isFinite(requestedAtMs) || respondedAtMs >= requestedAtMs;
    } catch {
      return false;
    }
  }

  private isSessionPersistedFinalized(
    sessionId: string | undefined,
    sessionPath?: string | null,
    afterRequestedAt?: string
  ): boolean {
    if (!sessionId) {
      return false;
    }
    if (sessionPath && this.hasPersistedCompletedTurn(sessionPath, afterRequestedAt)) {
      return true;
    }
    if (sessionPath && afterRequestedAt) {
      return this.hasPersistedRespondToUser(sessionPath, afterRequestedAt);
    }
    if (this.bindings.wasSessionFinalized(sessionId)) {
      return true;
    }
    return sessionPath ? this.hasPersistedRespondToUser(sessionPath) : false;
  }

  private pruneFinalizedSessionApprovals(sessionId: string | undefined): boolean {
    if (!sessionId) {
      return false;
    }
    const entries = Array.from(this.pendingApprovals.values()).filter(
      entry => entry.sessionId === sessionId && entry.status === 'pending'
    );
    if (entries.length === 0) {
      return false;
    }
    const sessionPath =
      entries
        .map(entry => this.resolveSessionPath(entry))
        .find(
          (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0
        ) ?? null;
    const newestRequestedAt = entries
      .map(entry => entry.requestedAt)
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .sort()
      .at(-1);
    if (!this.isSessionPersistedFinalized(sessionId, sessionPath, newestRequestedAt)) {
      return false;
    }
    for (const entry of entries) {
      void this.deleteFromStorage(entry.id, entry);
    }
    // Scheduled cleanup is not synchronous proof that approvals were removed.
    return false;
  }

  private async saveToStorage(entry: PendingApprovalEntry): Promise<void> {
    try {
      const sessionPath = this.resolveSessionPath(entry);
      if (!sessionPath) throw new Error('Approval write scope unknown');
      await withApprovalMutationFence(sessionPath, () =>
        this.storageManager.put(STORAGE_NAMESPACE, entry.id, entry));
    } catch (error) {
      console.error(`❌ [PausedToolService] Failed to save approval ${entry.id}:`, error);
    }
  }

  private async deleteFromStorage(
    toolExecutionId: string,
    knownEntry?: PendingApprovalEntry,
    options?: { skipUnchangedRefusal?: boolean }
  ): Promise<DeleteFromStorageOutcome> {
    // Assigned inside the fence callback; a holder keeps the type visible to the catch.
    const outcome: { refusal: CleanupCoverageFingerprint | null } = { refusal: null };
    let hadRefusalRecord = false;
    try {
      // Preliminary selection supplies scope only; all deletion authority is reread below.
      const entry = knownEntry ?? this.pendingApprovals.get(toolExecutionId) ??
        await this.storageManager.get<unknown>(STORAGE_NAMESPACE, toolExecutionId);
      if (!this.isValidPendingApprovalEntry(entry)) throw new Error('Approval deletion scope unknown');
      const sessionPath = this.resolveSessionPath(entry);
      if (!sessionPath) throw new Error('Approval deletion scope unknown');
      const selectedBytes = JSON.stringify(entry);
      if (options?.skipUnchangedRefusal) {
        const previous = await this.readCleanupRefusal(toolExecutionId);
        hadRefusalRecord = previous !== null;
        // Same entry bytes, same tool-use directory and same matching files means the
        // coverage check would refuse again; skip the fenced directory scan this start.
        if (previous && this.isCleanupRefusalCurrent(previous, toolExecutionId, entry.sessionId, selectedBytes)) {
          return 'skipped';
        }
      }
      await withApprovalMutationFence(sessionPath, async () => {
        const current = await this.storageManager.get<unknown>(STORAGE_NAMESPACE, toolExecutionId);
        if (!this.isValidPendingApprovalEntry(current) || current.id !== toolExecutionId ||
            this.resolveSessionPath(current) !== sessionPath ||
            JSON.stringify(current) !== selectedBytes || current.requestedAt !== entry.requestedAt) {
          throw new Error('Changed or unknown durable approval deletion request');
        }
        // Stamp the directory before scanning: a change during the scan leaves the
        // recorded refusal stale (rescanned next start), never falsely current.
        let directoryStamp: CoverageStamp | null | undefined;
        try {
          const directory = this.toolUseDirectoryForExactExecutionId(current.sessionId);
          directoryStamp = directory ? coverageStamp(directory) : null;
        } catch {
          directoryStamp = undefined; // Unknown: never recorded as an unchanged refusal.
        }
        const resolution = this.findExactIdToolUseResolution(toolExecutionId, current.sessionId);
        if (!resolution?.terminal) {
          if (directoryStamp !== undefined) {
            outcome.refusal = this.cleanupCoverageFingerprint(
              toolExecutionId, current.sessionId, selectedBytes, directoryStamp);
          }
          throw new Error(COVERAGE_REFUSAL);
        }
        await this.cleanupResolvedApproval(toolExecutionId, current.sessionId,
          resolution.records, current, true);
      });
      if (hadRefusalRecord) {
        await this.storageManager.delete(CLEANUP_REFUSAL_NAMESPACE, toolExecutionId).catch(() => {});
      }
      return 'deleted';
    } catch (error) {
      const refusal = outcome.refusal;
      if (refusal) {
        await this.storageManager.put(CLEANUP_REFUSAL_NAMESPACE, toolExecutionId, refusal).catch(() => {});
        // Startup reports refusals once in aggregate instead of one stack per entry.
        if (options?.skipUnchangedRefusal) return 'refused';
      }
      console.error(`❌ [PausedToolService] Failed to delete approval ${toolExecutionId}:`, error);
      return refusal ? 'refused' : 'failed';
    }
  }

  private async readCleanupRefusal(toolExecutionId: string): Promise<CleanupCoverageFingerprint | null> {
    try {
      const value = await this.storageManager.get<CleanupCoverageFingerprint>(CLEANUP_REFUSAL_NAMESPACE, toolExecutionId);
      return value && value.version === 1 && typeof value.entrySha256 === 'string' &&
        Array.isArray(value.files) ? value : null;
    } catch {
      return null;
    }
  }

  private cleanupCoverageFingerprint(
    toolExecutionId: string,
    sessionId: string | undefined,
    selectedBytes: string,
    directory: CoverageStamp | null
  ): CleanupCoverageFingerprint | null {
    try {
      const files = this.findToolUseFilesForExactExecutionId(toolExecutionId, sessionId).map(filePath => {
        const stamp = coverageStamp(filePath);
        if (!stamp) throw new Error('Coverage file disappeared');
        return { filePath, stamp };
      });
      return {
        version: 1,
        entrySha256: createHash('sha256').update(selectedBytes).digest('hex'),
        directory,
        files,
        refusedAt: new Date().toISOString(),
      };
    } catch {
      // Unknown coverage is never recorded as unchanged.
      return null;
    }
  }

  private isCleanupRefusalCurrent(
    previous: CleanupCoverageFingerprint,
    toolExecutionId: string,
    sessionId: string | undefined,
    selectedBytes: string
  ): boolean {
    try {
      if (previous.entrySha256 !== createHash('sha256').update(selectedBytes).digest('hex')) return false;
      const directory = this.toolUseDirectoryForExactExecutionId(sessionId);
      if (!sameStamp(previous.directory, directory ? coverageStamp(directory) : null)) return false;
      // Directory stamps cover added, removed and renamed files; file stamps cover
      // in-place rewrites of the matching records.
      return previous.files.every(({ filePath, stamp }) =>
        typeof filePath === 'string' && filePath.endsWith(`_${toolExecutionId}.json`) &&
        sameStamp(stamp, coverageStamp(filePath)));
    } catch {
      return false;
    }
  }

  private restorePendingApproval(entry: PendingApprovalEntry): void {
    if (this.hasRecentResolvedApprovalTombstone(entry.id)) {
      return;
    }
    const approvalEntry: PendingApprovalEntry = {
      pausedType: entry.pausedType ?? 'tool',
      ...entry,
      status: entry.status ?? 'pending',
    };
    if (!this.isValidPendingApprovalEntry(approvalEntry as unknown)) {
      return;
    }
    this.pendingApprovals.set(approvalEntry.id, approvalEntry);
    void this.saveToStorage(approvalEntry);
    if (approvalEntry.sessionId) {
      this.syncSessionPendingApproval(approvalEntry.sessionId);
    }
  }

  registerPendingApproval(entry: PendingApprovalEntry): void {
    this.resolvedApprovalTombstones.delete(entry.id);
    if (this.isRetiredManualInteraction(entry)) {
      console.log(
        `ℹ️ [PausedToolService] Ignoring retired manual interaction ${entry.id} for ${entry.sessionId ?? 'unknown session'}`
      );
      return;
    }
    if (
      entry.sessionId &&
      this.isSessionPersistedFinalized(
        entry.sessionId,
        this.resolveSessionPath(entry),
        entry.requestedAt
      )
    ) {
      console.log(
        `ℹ️ [PausedToolService] Ignoring approval for finalized session ${entry.sessionId}: ${entry.id}`
      );
      return;
    }

    const approvalEntry: PendingApprovalEntry = {
      pausedType: entry.pausedType ?? 'tool',
      ...entry,
      status: entry.status ?? 'pending',
    };
    if (!this.isValidPendingApprovalEntry(approvalEntry as unknown)) {
      console.error(
        '❌ [PausedToolService] Refusing to register invalid pending approval payload',
        {
          id: approvalEntry.id,
          toolName: approvalEntry.toolName,
        }
      );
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

    // waitForApprovalResolution publishes tool requests as soon as it installs the
    // live waiter. Publishing before then would briefly mark every new tool disconnected.
    if (entry.sessionId && approvalEntry.pausedType === 'manual') {
      this.syncSessionPendingApproval(entry.sessionId);
    }
    if (approvalEntry.pausedType !== 'manual') {
      void this.notifyEmailRelayPendingApproval(approvalEntry);
    }
  }

  private async notifyEmailRelayPendingApproval(entry: PendingApprovalEntry): Promise<void> {
    if (
      entry.status !== 'pending' ||
      !entry.sessionId ||
      !this.approvalNotifier ||
      this.emailApprovalNotificationsSent.has(entry.id)
    ) {
      return;
    }
    this.emailApprovalNotificationsSent.add(entry.id);
    try {
      await this.approvalNotifier.notifyPendingApproval(entry);
    } catch (error) {
      console.warn('⚠️ [PausedToolService] Failed to notify email relay for pending approval:', {
        id: entry.id.slice(0, 8),
        sessionId: entry.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  registerUserInputRequest(entry: PendingApprovalEntry): void {
    if (!entry.userInputRequest) throw new Error('Original native user input request required');
    validateCodexUserInputRequest(entry.userInputRequest, {
      threadId: entry.userInputRequest.threadId, turnId: entry.userInputRequest.turnId,
    });
    this.registerPendingApproval({ ...entry, pausedType: 'manual' });
    void this.notifyEmailRelayPendingApproval(entry);
  }

  /**
   * The decision already written for this exact request, if any. Read-only: it
   * grants nothing and changes nothing; it only lets a late or repeated decision
   * report what was decided instead of acting again.
   */
  readRecordedDecision(
    toolExecutionId: string, sessionId: string, employeeId: string
  ): { status: 'approved' | 'rejected'; resolvedAt?: string } | null {
    const filePaths = this.findToolUseFilesForExactExecutionId(toolExecutionId, sessionId, employeeId);
    for (const filePath of [...filePaths].reverse()) {
      try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) continue;
        const record = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, any>;
        if (!record || typeof record !== 'object' || record.metadata?.employeeId !== employeeId) continue;
        const status = [record.metadata?.approvalStatus, record.response?.status]
          .find((value): value is 'approved' | 'rejected' => value === 'approved' || value === 'rejected');
        if (!status) continue;
        const resolvedAt = [record.metadata?.resolvedAt, record.response?.resolvedAt]
          .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
        return { status, ...(resolvedAt ? { resolvedAt } : {}) };
      } catch {
        continue;
      }
    }
    return null;
  }

  getPendingApproval(toolExecutionId: string): PendingApprovalEntry | undefined {
    const entry = this.pendingApprovals.get(toolExecutionId);
    if (entry?.sessionId) {
      this.pruneResolvedDuplicateSessionApprovals(entry.sessionId);
      this.pruneFinalizedSessionApprovals(entry.sessionId);
    }
    return this.pendingApprovals.get(toolExecutionId);
  }

  private hasRecentResolvedApprovalTombstone(toolExecutionId: string): boolean {
    const resolvedAt = this.resolvedApprovalTombstones.get(toolExecutionId);
    if (resolvedAt === undefined) {
      return false;
    }
    if (Date.now() - resolvedAt < RESOLVED_APPROVAL_TOMBSTONE_TTL_MS) {
      return true;
    }
    this.resolvedApprovalTombstones.delete(toolExecutionId);
    return false;
  }

  async rehydratePendingApproval(
    toolExecutionId: string,
    options?: { sessionId?: string; employeeId?: string }
  ): Promise<PendingApprovalEntry | null> {
    if (this.hasRecentResolvedApprovalTombstone(toolExecutionId)) {
      return null;
    }
    const exactIdResolution = this.findExactIdToolUseResolution(
      toolExecutionId,
      options?.sessionId,
      options?.employeeId
    );
    if (exactIdResolution?.terminal) {
      const resolvedSessionId =
        options?.sessionId ??
        path.basename(path.dirname(path.dirname(exactIdResolution.terminal.filePath)));
      await this.reconcileExactIdToolUseDuplicates(
        toolExecutionId,
        resolvedSessionId,
        exactIdResolution
      );
      const current = this.pendingApprovals.get(toolExecutionId);
      return current?.status === 'pending' ? current : null;
    }
    const existing = this.pendingApprovals.get(toolExecutionId);
    if (existing && options?.employeeId && existing.employeeId !== options.employeeId) return null;
    if (existing?.status === 'pending' && !this.isPendingApprovalExpired(existing)) {
      return !options?.employeeId || existing.employeeId === options.employeeId ? existing : null;
    }

    if (existing?.status === 'pending' && this.isPendingApprovalExpired(existing)) {
      await this.clearExpiredApprovalState(toolExecutionId, existing.sessionId, existing.requestedAt);
    }
    const toolUseFilePath = this.findPendingApprovalToolUseFile(
      toolExecutionId,
      options?.sessionId,
      options?.employeeId
    );
    if (!toolUseFilePath) {
      return null;
    }

    try {
      const raw = await fs.promises.readFile(toolUseFilePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, any>;
      const metadata =
        parsed.metadata && typeof parsed.metadata === 'object'
          ? (parsed.metadata as Record<string, any>)
          : null;
      if (metadata?.userInputRequest && !this.hasExecutionOwner(toolExecutionId)) return null;
      const request =
        parsed.request && typeof parsed.request === 'object'
          ? (parsed.request as Record<string, any>)
          : null;
      const requestArguments =
        request?.arguments && typeof request.arguments === 'object'
          ? (request.arguments as Record<string, any>)
          : null;
      if (metadata?.pausedType === 'manual' && request?.toolName === 'p1_system' &&
          ['respond_to_user', 'request_clarification'].includes(requestArguments?.action)) return null;
      const response =
        parsed.response && typeof parsed.response === 'object'
          ? (parsed.response as Record<string, any>)
          : null;

      const responseStatus = typeof response?.status === 'string' ? response.status : null;
      const approvalStatus =
        typeof metadata?.approvalStatus === 'string' ? metadata.approvalStatus : null;
      const isStillPending =
        responseStatus === 'pending_approval' ||
        approvalStatus === 'pending';
      if (!isStillPending) {
        return null;
      }

      const employeeId =
        typeof metadata?.employeeId === 'string' && metadata.employeeId.trim().length > 0
          ? metadata.employeeId.trim()
          : null;
      if (options?.employeeId && employeeId !== options.employeeId) return null;
      const toolName =
        typeof request?.toolName === 'string' && request.toolName.trim().length > 0
          ? request.toolName.trim()
          : null;
      const requestedAt =
        typeof metadata?.requestedAt === 'string' && metadata.requestedAt.trim().length > 0
          ? metadata.requestedAt
          : typeof parsed.timestamp === 'string' && parsed.timestamp.trim().length > 0
            ? parsed.timestamp
            : null;
      const sessionPath = path.dirname(path.dirname(toolUseFilePath));
      const sessionId = path.basename(sessionPath);

      if (
        this.hasPersistedApprovalResolution(sessionPath, toolExecutionId, requestedAt ?? undefined)
      ) {
        await this.clearExpiredApprovalState(toolExecutionId, sessionId, requestedAt ?? undefined);
        const current = this.pendingApprovals.get(toolExecutionId);
        return current?.status === 'pending' ? current : null;
      }

      if (!employeeId || !toolName || !requestedAt || !sessionId) {
        return null;
      }
      if (this.isPendingApprovalExpired({ requestedAt })) {
        await this.reconcileExpiredToolUseApproval(
          toolUseFilePath,
          parsed,
          toolExecutionId,
          sessionId
        );
        const current = this.pendingApprovals.get(toolExecutionId);
        return current?.status === 'pending' ? current : null;
      }

      const presentationSource =
        metadata?.presentation && typeof metadata.presentation === 'object'
          ? (metadata.presentation as Record<string, any>)
          : metadata;
      const entry: PendingApprovalEntry = {
        id: toolExecutionId,
        employeeId,
        toolName,
        presentation: {
          resolvedToolId:
            typeof presentationSource?.resolvedToolId === 'string' &&
            presentationSource.resolvedToolId.trim().length > 0
              ? presentationSource.resolvedToolId.trim()
              : toolName,
          displayName:
            typeof presentationSource?.displayName === 'string' &&
            presentationSource.displayName.trim().length > 0
              ? presentationSource.displayName.trim()
              : toolName,
          actionLabel:
            typeof presentationSource?.actionLabel === 'string'
              ? presentationSource.actionLabel
              : null,
          appIcon:
            typeof presentationSource?.appIcon === 'string' ? presentationSource.appIcon : null,
          appId: typeof presentationSource?.appId === 'string' ? presentationSource.appId : null,
        },
        arguments: requestArguments && typeof requestArguments === 'object' ? requestArguments : {},
        sessionId,
        sessionPath,
        requestedAt,
        status: 'pending',
        // Preserve the original durable waiter across runtime generations. This
        // prevents an approval reader from replaying its action in a new REPL.
        ...(metadata && Number.isSafeInteger(metadata.executionOwnerPid) && metadata.executionOwnerPid > 0
          ? { executionOwnerPid: metadata.executionOwnerPid }
          : {}),
        ...(typeof metadata?.message === 'string' ? { message: metadata.message } : {}),
        ...(typeof metadata?.approvalRequest === 'string'
          ? { approvalRequest: metadata.approvalRequest }
          : {}),
      };

      this.restorePendingApproval(entry);
      return entry;
    } catch {
      return null;
    }
  }

  async rehydratePendingApprovalsForSession(
    sessionId: string | undefined,
    employeeId?: string
  ): Promise<PendingApprovalEntry[]> {
    if (!sessionId) {
      return [];
    }

    const existing = this.listPendingApprovalsForSession(sessionId).filter(entry => !employeeId || entry.employeeId === employeeId);
    if (existing.length > 0) {
      return existing;
    }

    try {
      const keys = await this.storageManager.list(STORAGE_NAMESPACE);
      const restored: PendingApprovalEntry[] = [];
      for (const key of keys) {
        const entry = await this.storageManager.get<unknown>(STORAGE_NAMESPACE, key);
        if (!this.isValidPendingApprovalEntry(entry)) {
          continue;
        }
        if (
          entry.status === 'pending' &&
          entry.sessionId === sessionId &&
          (!employeeId || entry.employeeId === employeeId) &&
          this.shouldRestorePendingApproval(entry)
        ) {
          this.pendingApprovals.set(entry.id, entry);
          restored.push(entry);
        }
      }

      if (restored.length > 0) {
        this.syncSessionPendingApproval(sessionId);
      }
    } catch (error) {
      console.warn(
        `⚠️ [PausedToolService] Failed to rehydrate pending approvals for session ${sessionId}:`,
        error
      );
    }

    const restoredFromStorage = this.listPendingApprovalsForSession(sessionId).filter(entry => !employeeId || entry.employeeId === employeeId);
    if (restoredFromStorage.length > 0) {
      return restoredFromStorage;
    }

    const restoredFromToolUse =
      await this.rehydratePendingApprovalsFromToolUseForSession(sessionId, employeeId);
    if (restoredFromToolUse.length > 0) {
      console.log('🔄 [PausedToolService] Rehydrated pending approvals from tool-use files', {
        sessionId,
        count: restoredFromToolUse.length,
      });
    }
    return restoredFromToolUse;
  }

  private async rehydratePendingApprovalsFromToolUseForSession(
    sessionId: string,
    employeeId?: string
  ): Promise<PendingApprovalEntry[]> {
    const userDataPath = this.normalizeNonEmptyString(
      (this.storageManager as unknown as { userDataPath?: unknown }).userDataPath
    );
    if (!userDataPath) {
      return [];
    }
    const toolUseDirs = [
      path.join(this.bindings.resolveSessionPath({ sessionId, employeeId }), 'tool-use'),
    ];
    const restored: PendingApprovalEntry[] = [];
    try {
      for (const toolUseDir of toolUseDirs) {
        if (!fs.existsSync(toolUseDir)) {
          continue;
        }
        const fileNames = fs
          .readdirSync(toolUseDir)
          .filter(fileName => fileName.endsWith('.json'))
          .sort();
        for (const fileName of fileNames) {
          const filePath = path.join(toolUseDir, fileName);
          let toolExecutionId: string | null = null;
          try {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, any>;
            const response =
              parsed.response && typeof parsed.response === 'object'
                ? (parsed.response as Record<string, unknown>)
                : null;
            const metadata =
              parsed.metadata && typeof parsed.metadata === 'object'
                ? (parsed.metadata as Record<string, unknown>)
                : null;
            if (
              response?.status !== 'pending_approval' &&
              metadata?.approvalStatus !== 'pending'
            ) {
              continue;
            }
            toolExecutionId =
              this.normalizeNonEmptyString(metadata?.id) ??
              this.normalizeNonEmptyString(fileName.replace(/^[^_]+_/, '').replace(/\.json$/, ''));
          } catch {
            continue;
          }
          if (!toolExecutionId || this.pendingApprovals.has(toolExecutionId)) {
            continue;
          }
          const entry = await this.rehydratePendingApproval(toolExecutionId, { sessionId, employeeId });
          if (entry) {
            restored.push(entry);
          }
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [PausedToolService] Failed to scan tool-use approvals for session ${sessionId}:`,
        error
      );
    }
    return this.listPendingApprovalsForSession(sessionId).length > 0
      ? this.listPendingApprovalsForSession(sessionId)
      : restored;
  }

  consumePendingApproval(
    toolExecutionId: string,
    resolution?: {
      status: 'approved' | 'rejected';
      resolvedAt?: string;
      message?: string;
      chosenActionId?: string;
      userInputAnswers?: NativeUserInputAnswers;
      userInputAuthor?: import('@aglit-ai/types').RuntimeApi.MessageAuthor;
      decisionActor?: ApprovalDecisionActor;
      rejectionSource?: ApprovalRejectionSource;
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
    const resolvedForStorage = this.pendingApprovals.get(toolExecutionId);
    this.resolvedApprovalTombstones.set(toolExecutionId, Date.now());
    this.pendingApprovals.delete(toolExecutionId);
    void this.deleteFromStorage(toolExecutionId, resolvedForStorage);
    this.refreshApprovalProjection(entry);

    // Return the (potentially updated) entry
    return entry ? { ...entry, ...(resolution || {}) } : undefined;
  }

  listPendingApprovalSessionIds(): string[] {
    const sessionIds = new Set<string>();
    for (const entry of this.pendingApprovals.values()) {
      if (entry.status !== 'pending') {
        continue;
      }
      const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId.trim() : '';
      if (sessionId) {
        sessionIds.add(sessionId);
      }
    }
    return Array.from(sessionIds);
  }

  /** Recovery must neither prune approvals nor hydrate/mutate session state. */
  inspectApprovalsForNativeMcpRecovery(sessionId: string, employeeId: string, sessionPath: string): NativeMcpRecoveryGate {
    const inspectMemory = (): NativeMcpRecoveryGate => {
      for (const entry of this.pendingApprovals.values()) {
        if (!entry.sessionId || !entry.employeeId) return 'unknown';
        if (entry.sessionId !== sessionId) continue;
        if (entry.employeeId !== employeeId) return 'unknown';
        if (!['pending', 'approved', 'rejected'].includes(entry.status)) return 'unknown';
        if (entry.status === 'pending') return 'pending';
      }
      return 'clear';
    };
    const memory = inspectMemory();
    if (memory !== 'clear') return memory;
    const session = inspectRecoverySession(sessionPath, employeeId);
    if (session !== 'clear') return session;
    const durable = inspectDurableRecoveryApprovals(
      this.storageManager.getToolApprovalRecoveryStore(), sessionId, employeeId
    );
    if (durable !== 'clear') return durable;
    // Remain synchronous through the final memory check and caller's filesystem mutation.
    return inspectMemory();
  }

  listPendingApprovalsForSession(sessionId: string | undefined): PendingApprovalEntry[] {
    if (!sessionId) {
      return [];
    }
    this.pruneLegacyRespondToUserWaits(sessionId);
    this.pruneResolvedDuplicateSessionApprovals(sessionId);
    this.pruneFinalizedSessionApprovals(sessionId);
    const all = Array.from(this.pendingApprovals.values());
    let filtered = all.filter(entry => entry.sessionId === sessionId && entry.status === 'pending');
    if (this.bindings.wasSessionFinalized(sessionId)) {
      filtered = filtered.filter(entry => entry.pausedType === 'manual');
    }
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

  async readPendingRequests(targets: Array<{ employeeId: string; sessionId: string }>): Promise<SessionPausedAction[]> {
    if (!this.storageManager.readPendingRequests) throw Error('Pending request SQL storage unavailable');
    await this.ensureStorageLoaded();
    const entries = await this.storageManager.readPendingRequests<PendingApprovalEntry>(targets);
    return entries.filter(entry => this.isValidPendingApprovalEntry(entry) && entry.status === 'pending' &&
      !this.isRetiredManualInteraction(entry) &&
      !this.findExactIdToolUseResolution(entry.id, entry.sessionId)?.terminal &&
      (!entry.sessionId || !this.bindings.wasSessionFinalized(entry.sessionId) || entry.pausedType === 'manual') &&
      (!entry.userInputRequest || this.hasExecutionOwner(entry.id)))
      .sort((left, right) => this.compareRequestOrder(left, right))
      .map(entry => this.toSessionPausedAction(entry));
  }

  getSessionPendingApprovals(sessionId: string | undefined): SessionPausedAction[] {
    return this.listPendingApprovalsForSession(sessionId)
      // Preserve the original request in history even after the owning process exits.
      .filter(entry => entry.pausedType !== 'manual' && !entry.userInputRequest)
      .sort((left, right) => this.compareRequestOrder(left, right))
      .map(entry => this.toSessionPausedAction(entry));
  }

  getSessionPausedAction(sessionId: string | undefined): SessionPausedAction | null {
    if (!sessionId) {
      return null;
    }
    this.pruneLegacyRespondToUserWaits(sessionId);
    this.pruneResolvedDuplicateSessionApprovals(sessionId);
    this.pruneFinalizedSessionApprovals(sessionId);
    const selected = this.firstSessionRequest(sessionId);
    return selected ? this.toSessionPausedAction(selected) : null;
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

  clearPendingApprovalsForSession(sessionId: string | undefined): void {
    if (!sessionId) {
      return;
    }
    for (const [toolExecutionId, entry] of Array.from(this.pendingApprovals.entries())) {
      if (entry.sessionId !== sessionId) {
        continue;
      }
      this.pendingApprovals.delete(toolExecutionId);
      this.deleteFromStorage(toolExecutionId);
    }
    this.syncSessionPendingApproval(sessionId);
  }

  /**
   * Wait for a pending approval to be resolved (approved or rejected).
   * Uses a resolver callback pattern to receive the actual resolution status,
   * delivering decisions directly to the live original caller.
   *
   * @param toolExecutionId - The ID of the pending approval to wait for
   * @param options - Configuration options
   * @returns The resolved approval entry with actual status (approved/rejected/aborted)
   */
  async waitForApprovalResolution(
    toolExecutionId: string,
    options: { abortSignal?: AbortSignal } = {}
  ): Promise<{ status: 'approved' | 'rejected' | 'aborted'; entry?: PendingApprovalEntry }> {
    if (options.abortSignal?.aborted) return { status: 'aborted' };
    const entry = this.pendingApprovals.get(toolExecutionId);
    if (!entry) return { status: 'aborted' };
    if (entry.status !== 'pending') return { status: entry.status, entry };
    if (entry.executionOwnerPid !== process.pid || this.approvalResolvers.has(toolExecutionId))
      return { status: 'aborted' };
    let registered: ApprovalResolver | undefined;
    let abort: (() => void) | undefined;
    this.executionOwners.add(toolExecutionId);
    try {
      const resolved = await new Promise<PendingApprovalEntry>((resolve, reject) => {
        registered = { resolve, reject };
        this.approvalResolvers.set(toolExecutionId, registered);
        this.syncSessionPendingApproval(entry.sessionId);
        abort = () => reject(new Error('Approval request cancelled'));
        options.abortSignal?.addEventListener('abort', abort, { once: true });
        if (options.abortSignal?.aborted) abort();
      });
      return { status: resolved.status as 'approved' | 'rejected', entry: resolved };
    } catch {
      return { status: 'aborted' };
    } finally {
      this.executionOwners.delete(toolExecutionId);
      if (abort) options.abortSignal?.removeEventListener('abort', abort);
      if (this.approvalResolvers.get(toolExecutionId) === registered)
        this.approvalResolvers.delete(toolExecutionId);
      this.refreshApprovalProjection(entry);
    }
  }

  private approvalRecordMatchesRequest(
    entry: PendingApprovalEntry,
    record: Record<string, any>
  ): boolean {
    return (
      record.metadata?.id === entry.id &&
      (record.metadata?.requestedAt ?? record.timestamp) === entry.requestedAt &&
      record.metadata?.employeeId === entry.employeeId &&
      record.metadata?.sessionId === entry.sessionId &&
      record.request?.toolName === entry.toolName &&
      Boolean(record.request?.arguments && record.metadata?.arguments) &&
      // Optional undefined fields are omitted by the original durable JSON writer.
      isDeepStrictEqual(record.request.arguments, JSON.parse(JSON.stringify(entry.arguments))) &&
      isDeepStrictEqual(record.metadata.arguments, record.request.arguments)
    );
  }

  private approvalRecordIsPending(
    entry: PendingApprovalEntry,
    record: Record<string, any>
  ): boolean {
    // logPendingApproval stores PendingApprovalEntry as metadata. The response alone
    // uses pending_approval; approvalStatus is added only when a decision is written.
    return this.approvalRecordMatchesRequest(entry, record) &&
      record.metadata.status === 'pending' &&
      (record.metadata.approvalStatus == null || record.metadata.approvalStatus === 'pending') &&
      record.response?.status === 'pending_approval' &&
      record.metadata.completedAt == null && record.metadata.resolvedAt == null;
  }

  private findPendingApprovalToolUseFile(
    toolExecutionId: string,
    sessionId?: string,
    employeeId?: string
  ): string | null {
    const resolution = this.findExactIdToolUseResolution(toolExecutionId, sessionId, employeeId);
    if (!resolution || resolution.terminal) {
      return null;
    }
    return resolution.records[resolution.records.length - 1]?.filePath ?? null;
  }

  private toolUseDirectoryForExactExecutionId(sessionId?: string, employeeId?: string): string | null {
    return sessionId
      ? path.join(this.bindings.resolveSessionPath({ sessionId, employeeId }), 'tool-use')
      : null;
  }

  private findToolUseFilesForExactExecutionId(
    toolExecutionId: string,
    sessionId?: string,
    employeeId?: string
  ): string[] {
    const userDataPath = this.normalizeNonEmptyString(
      (this.storageManager as unknown as { userDataPath?: unknown }).userDataPath
    );
    if (!userDataPath) {
      return [];
    }
    const suffix = `_${toolExecutionId}.json`;
    try {
      const matches: string[] = [];
      const toolUseDir = this.toolUseDirectoryForExactExecutionId(sessionId, employeeId);
      const toolUseDirs = toolUseDir ? [toolUseDir] : [];
      for (const toolUseDir of toolUseDirs) {
        if (!fs.existsSync(toolUseDir)) {
          continue;
        }
        const files = fs
          .readdirSync(toolUseDir)
          .filter(fileName => fileName.endsWith(suffix))
          .sort();
        for (const fileName of files) {
          matches.push(path.join(toolUseDir, fileName));
        }
      }
      return matches.sort();
    } catch {
      return [];
    }
  }
}
