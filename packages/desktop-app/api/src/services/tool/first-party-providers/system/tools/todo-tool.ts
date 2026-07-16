import type {
  CallToolResult,
  P1TodoInput,
  TodoAddInput,
  TodoMarkInProgressInput,
  TodoMarkDoneInput,
  TodoViewInput,
  SessionTodoItem,
  SessionTodoItemStatus,
  SessionTodoProof,
} from '@aglit-ai/types';
import fs from 'node:fs';
import path from 'node:path';

import { ChatHistoryService } from '../../../../chat/chat-history-service';
import { SessionTodoService } from '../../../../chat/session-todo-service';
import { PathManager } from '../../../../../utils/path-manager';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { ensureSyntheticNonImageProofImage } from '../../terminal/terminal-proof-image-service';
import {
  cropProofImage,
  isEffectivelyBlackProofImage,
  normalizeProofBoundingBox,
} from '../../../proof-image-quality';

// All valid actions for p1_todo
type TodoAction = 'add' | 'mark_in_progress' | 'mark_done' | 'view';

type ProofResolutionResult =
  | { proof: SessionTodoProof; error?: undefined }
  | { proof: null; error?: string };

type TodoCompletedNotifier = (details: {
  agentId: string;
  sessionId: string;
  todoContent: string;
  completionSummary: string;
  proofLabel: string;
  imageUrl?: string;
}) => Promise<void>;

type TodoCancelledNotifier = (details: {
  agentId: string;
  sessionId: string;
  todoContent: string;
  cancelledReason: string;
  cancelledType?: string;
}) => Promise<void>;

const TRANSIENT_TOOL_STATE_REASON_PATTERN =
  /\b(pending_execution|pending_approval|metadata\.isexecuting|isexecuting|still executing|tool pipeline|tool execution|stuck|timeout|timed out|transient|unstable)\b/i;

const CONCRETE_IMPOSSIBLE_REASON_PATTERN =
  /\b(not possible|impossible|no longer needed|user cancelled|permission denied|access denied|missing credential|missing permission|service removed|unsupported|not available)\b/i;

const REPAIRABLE_BLOCKER_CONTEXT_PATTERN =
  /\b(p0|production|validation|runtime|deploy(?:ment)?|tool|browser|desktop|mobile|stream|webrtc|managed device|macos|tcc|accessibility|screen recording|automation|permission|login|log in|sign in|auth(?:entication)?|reauth|oauth|gcloud|credential|mfa|verification code)\b/i;

const REPAIRABLE_BLOCKER_STATE_PATTERN =
  /\b(block(?:ed|er|ing)?|defect|regression|fail(?:ed|ing)?|broken|crash(?:ed)?|unavailable|permission denied|missing (?:permission|credential|authentication)|auth(?:entication)? required|login required|sign in required|reauth(?:entication)? required|mfa required|verification code required|tcc|timeout|timed out|stuck|transient)\b/i;

const VAGUE_CANCELLATION_REASON_PATTERN =
  /^(?:because\s+)?(?:placeholder|reason placeholder|cancelled|canceled|cancelled reason|canceled reason|n\/a|na|none|unknown|not applicable|no reason|todo cancelled|todo canceled|other|error)$/i;

const NOTIFICATION_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

const asRecord = (value: unknown): Record<string, unknown> | undefined => {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
};

const pickFirstNonEmptyString = (...values: unknown[]): string | undefined => {
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
};

const collectReferencedExecutionIds = (value: unknown, target: Set<string>): void => {
  if (!value || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectReferencedExecutionIds(item, target);
    }
    return;
  }

  const record = value as Record<string, unknown>;
  for (const [key, childValue] of Object.entries(record)) {
    if (
      /^(?:toolExecutionId|tool_execution_id|targetToolExecutionId|target_tool_execution_id|proofToolExecutionId|proof_tool_execution_id)$/i.test(
        key
      ) &&
      typeof childValue === 'string' &&
      childValue.trim().length > 0
    ) {
      target.add(childValue.trim());
      continue;
    }
    collectReferencedExecutionIds(childValue, target);
  }
};

const normalizeTodoAddItem = (item: unknown): string | null => {
  if (typeof item === 'string') {
    const trimmed = item.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  const record = asRecord(item);
  const text = pickFirstNonEmptyString(record?.content, record?.text, record?.title, record?.step);
  return text ?? null;
};

const extractFramePathFromRecord = (
  record: Record<string, unknown> | undefined
): string | undefined => {
  if (!record) {
    return undefined;
  }

  const latestFrame = asRecord(record.latestFrame);
  const afterFrame = asRecord(record.afterFrame);
  const beforeFrame = asRecord(record.beforeFrame);
  const frame = asRecord(record.frame);
  const screenshot = asRecord(record.screenshot);
  const screenshotMeta = asRecord(screenshot?.metadata);

  return pickFirstNonEmptyString(
    screenshot?.sessionAssetUri,
    screenshot?.screenshotPath,
    screenshotMeta?.sessionAssetUri,
    screenshotMeta?.screenshotPath,
    record.sessionAssetUri,
    record.screenshotPath,
    record.latestScreenshot,
    record.thumbnailPath,
    afterFrame?.path,
    afterFrame?.sessionAssetUri,
    afterFrame?.localPath,
    afterFrame?.hostPath,
    latestFrame?.path,
    latestFrame?.sessionAssetUri,
    latestFrame?.localPath,
    latestFrame?.hostPath,
    beforeFrame?.path,
    beforeFrame?.sessionAssetUri,
    frame?.path,
    frame?.sessionAssetUri,
    record.framePath,
    record.latestFramePath,
    record.latestFrameHostPath,
    record.latestFrameLocalPath,
    record.capturePath,
    record.outputPath,
    record.localPath,
    record.hostPath,
    record.path
  );
};

const resolveProofFramePath = (execution: Record<string, unknown>): string | undefined => {
  const executionMeta = asRecord(execution._meta);
  const executionMetadata = asRecord(execution.metadata);
  const result = asRecord(execution.result);
  const resultMeta = asRecord(result?._meta);
  const resultMetadata = asRecord(result?.metadata);
  const fullToolData = asRecord(execution.fullToolData);
  const response = asRecord(fullToolData?.response);
  const responseMeta = asRecord(response?._meta);
  const responseMetaResult = asRecord(responseMeta?.result);
  const responseMetadata = asRecord(response?.metadata);

  return (
    extractFramePathFromRecord(executionMeta) ??
    extractFramePathFromRecord(responseMeta) ??
    extractFramePathFromRecord(responseMetaResult) ??
    extractFramePathFromRecord(resultMeta) ??
    extractFramePathFromRecord(responseMetadata) ??
    extractFramePathFromRecord(resultMetadata) ??
    extractFramePathFromRecord(executionMetadata) ??
    extractFramePathFromRecord(response) ??
    extractFramePathFromRecord(result)
  );
};

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

/**
 * Unified tool for session todo management
 * Actions: add, mark_in_progress, mark_done, view
 */
export class TodoTool extends BaseTool {
  constructor(
    private todoService: SessionTodoService,
    private chatHistoryService: ChatHistoryService,
    private notifyTodoCompleted?: TodoCompletedNotifier,
    private notifyTodoCancelled?: TodoCancelledNotifier
  ) {
    super();
  }

  get id(): string {
    return 'p1_todo';
  }

  get displayName(): string {
    return 'Todo';
  }

  get description(): string {
    return 'Manage session todos. Add items, mark done/cancelled, or view list.';
  }

  get shortDescription(): string {
    return 'Manage session todo list';
  }

  get categories(): string[] {
    return ['System'];
  }

  async execute(args: P1TodoInput, context?: ToolExecutionContext): Promise<CallToolResult> {
    const agentId = context?.agentId;
    const sessionId = context?.sessionId;

    if (!agentId || !sessionId) {
      return this.createErrorResult('Missing agentId or sessionId in context', {
        windowId: 'system',
      });
    }

    // Backward-compatible alias: some providers still emit action="complete".
    const rawAction = (args as { action?: string }).action;
    const normalizedAction: TodoAction =
      rawAction === 'complete' ? 'mark_done' : (rawAction as TodoAction);

    // Exhaustive switch ensures all actions are handled
    switch (normalizedAction) {
      case 'add':
        return this.addTodos(agentId, sessionId, (args as TodoAddInput).items);
      case 'mark_in_progress':
        return this.markInProgress(agentId, sessionId, args as TodoMarkInProgressInput);
      case 'mark_done':
        return this.markDone(agentId, sessionId, args as TodoMarkDoneInput);
      case 'view': {
        const viewArgs = args as TodoViewInput;
        return this.viewTodos(agentId, sessionId, viewArgs.statusFilter, viewArgs.includeProofs);
      }
      default: {
        return assertNever(normalizedAction as never);
      }
    }
  }

  private async markInProgress(
    agentId: string,
    sessionId: string,
    args: TodoMarkInProgressInput
  ): Promise<CallToolResult> {
    const todoId = typeof args.todoId === 'string' ? args.todoId.trim() : '';
    if (!todoId) {
      return this.createErrorResult('todoId is required', { windowId: 'system' });
    }
    const existingTodo = await this.todoService.getItem(agentId, sessionId, todoId);
    if (!existingTodo) {
      return this.createErrorResult(`Todo with id '${todoId}' not found`, { windowId: 'system' });
    }
    if (existingTodo.status === 'completed' || existingTodo.status === 'cancelled') {
      return this.createErrorResult(
        `Todo '${todoId}' is already ${existingTodo.status}. Cannot update resolved todos.`,
        { windowId: 'system' }
      );
    }
    const updatedItem = await this.todoService.markInProgress(agentId, sessionId, todoId);
    if (!updatedItem) {
      return this.createErrorResult(`Failed to update todo '${todoId}'`, { windowId: 'system' });
    }
    await this.emitTodosUpdated(agentId, sessionId);
    return this.createSuccessResult(
      { action: 'mark_in_progress', success: true, todo: updatedItem },
      'system',
      `Marked todo in progress: "${updatedItem.content}"`
    );
  }

  private async addTodos(
    agentId: string,
    sessionId: string,
    items?: unknown[]
  ): Promise<CallToolResult> {
    if (!Array.isArray(items) || items.length === 0) {
      return this.createErrorResult('items must be a non-empty array of todo text strings', {
        windowId: 'system',
      });
    }

    const validItems = items
      .map(normalizeTodoAddItem)
      .filter((item): item is string => typeof item === 'string' && item.length > 0);

    if (validItems.length === 0) {
      return this.createErrorResult(
        'No valid todo items provided. Use strings or objects with text/content.',
        {
          windowId: 'system',
        }
      );
    }

    try {
      const { addedItems, allItems } = await this.todoService.addTodos(
        agentId,
        sessionId,
        validItems
      );

      const addedList = addedItems
        .map((item, idx) => `${idx + 1}. ${item.content} (id: ${item.id})`)
        .join('\n');

      const summary = {
        total: allItems.length,
        pending: allItems.filter(i => i.status === 'pending').length,
        inProgress: allItems.filter(i => i.status === 'in_progress').length,
        completed: allItems.filter(i => i.status === 'completed').length,
        cancelled: allItems.filter(i => i.status === 'cancelled').length,
      };

      await this.emitTodosUpdated(agentId, sessionId);

      return this.createSuccessResult(
        {
          addedCount: addedItems.length,
          addedItems: addedItems.map(i => ({ id: i.id, content: i.content })),
          summary,
        },
        'system',
        `Added ${addedItems.length} todo(s):\n${addedList}\n\nTotal todos: ${summary.total} (${summary.pending} pending, ${summary.inProgress} in progress, ${summary.completed} completed, ${summary.cancelled} cancelled)`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to add todos: ${errorMessage}`, { windowId: 'system' });
    }
  }

  private async markDone(
    agentId: string,
    sessionId: string,
    args: TodoMarkDoneInput
  ): Promise<CallToolResult> {
    const {
      todoId,
      toolExecutionId,
      userCompleted,
      proof: explicitProofInput,
      windowId,
      cancelledType,
      cancelledReason,
      notes,
      completionSummary,
    } = args;

    if (typeof todoId !== 'string' || !todoId.trim()) {
      return this.createErrorResult('todoId is required', { windowId: 'system' });
    }

    const explicitProof = asRecord(explicitProofInput);
    const proofExecutionId = pickFirstNonEmptyString(explicitProof?.toolExecutionId);
    const proofImageAssetUri = pickFirstNonEmptyString(explicitProof?.imageAssetUri);
    const proofCaption = pickFirstNonEmptyString(explicitProof?.caption);
    const proofBoundingBox = normalizeProofBoundingBox(explicitProof?.boundingBox);
    const hasToolProof = Boolean(proofExecutionId && proofImageAssetUri);
    const hasCancellation = typeof cancelledType === 'string' && cancelledType.trim().length > 0;
    const trimmedCancellationReason = cancelledReason?.trim();
    const trimmedCompletionSummary = completionSummary?.trim();

    if (userCompleted === true || (toolExecutionId && toolExecutionId.trim().length > 0)) {
      return this.createErrorResult(
        'Todo completion requires proof.toolExecutionId and proof.imageAssetUri. Manual or execution-only completion is no longer accepted.',
        { windowId: 'system' }
      );
    }
    if (explicitProof && explicitProof.boundingBox !== undefined && !proofBoundingBox) {
      return this.createErrorResult(
        'proof.boundingBox must define a positive normalized area fully inside the image.',
        { windowId: 'system' }
      );
    }
    if (explicitProof && (!proofExecutionId || !proofImageAssetUri)) {
      return this.createErrorResult(
        'proof.toolExecutionId and proof.imageAssetUri are both required for todo completion.',
        { windowId: 'system' }
      );
    }
    if (proofImageAssetUri && !proofImageAssetUri.startsWith('/session-assets/')) {
      return this.createErrorResult(
        'proof.imageAssetUri must be an agent/session-scoped /session-assets/... image URI.',
        { windowId: 'system' }
      );
    }

    const actionCount = [hasToolProof, hasCancellation].filter(Boolean).length;

    if (actionCount === 0) {
      return this.createErrorResult(
        'Must provide proof with an explicit completed image execution, or cancelledType for cancellation.',
        { windowId: 'system' }
      );
    }

    if (actionCount > 1) {
      return this.createErrorResult('Provide only ONE of: proof or cancelledType', {
        windowId: 'system',
      });
    }

    if (hasToolProof && !trimmedCompletionSummary) {
      return this.createErrorResult(
        'completionSummary is required for todo completion and must explain what changed and how the todo was completed.',
        { windowId: 'system' }
      );
    }

    if (hasCancellation && (!trimmedCancellationReason || trimmedCancellationReason.length === 0)) {
      return this.createErrorResult('cancelledReason is required when cancelledType is provided', {
        windowId: 'system',
      });
    }

    if (
      hasCancellation &&
      trimmedCancellationReason &&
      this.isTransientToolWaitingReason(trimmedCancellationReason)
    ) {
      return this.createErrorResult(
        'Cannot cancel this todo for transient tool waiting/instability. Keep the todo open, wait/retry, or provide a concrete not-possible reason tied to the todo.',
        { windowId: 'system' }
      );
    }

    if (
      hasCancellation &&
      trimmedCancellationReason &&
      this.isVagueCancellationReason(trimmedCancellationReason)
    ) {
      return this.createErrorResult(
        'Cannot cancel this todo with a placeholder or vague reason. Provide the concrete reason the todo is no longer needed, impossible, or intentionally cancelled.',
        { windowId: 'system' }
      );
    }

    try {
      const existingTodo = await this.todoService.getItem(agentId, sessionId, todoId);
      if (!existingTodo) {
        return this.createErrorResult(`Todo with id '${todoId}' not found`, { windowId: 'system' });
      }

      if (existingTodo.status === 'completed' || existingTodo.status === 'cancelled') {
        return this.createErrorResult(
          `Todo '${todoId}' is already ${existingTodo.status}. Cannot update resolved todos.`,
          { windowId: 'system' }
        );
      }

      if (
        hasCancellation &&
        trimmedCancellationReason &&
        this.isRepairableRuntimeBlockerCancellation(
          trimmedCancellationReason,
          existingTodo.content,
          cancelledType
        )
      ) {
        return this.createErrorResult(
          'Cannot cancel this todo for a repairable runtime/deploy/tool blocker. Keep the todo unresolved and perform recovery work, or use a concrete no-longer-needed reason after the blocker is fixed elsewhere.',
          { windowId: 'system' }
        );
      }

      // Handle cancellation
      if (hasCancellation) {
        const validTypes = ['not_possible', 'no_longer_needed', 'error', 'other'] as const;
        const typedCancelledType = validTypes.includes(cancelledType as (typeof validTypes)[number])
          ? (cancelledType as (typeof validTypes)[number])
          : 'other';

        const updatedItem = await this.todoService.markCancelled(
          agentId,
          sessionId,
          todoId,
          typedCancelledType,
          trimmedCancellationReason!,
          notes
        );

        if (!updatedItem) {
          return this.createErrorResult(`Failed to update todo '${todoId}'`, {
            windowId: 'system',
          });
        }

        const typeLabel = {
          not_possible: 'not possible',
          no_longer_needed: 'no longer needed',
          error: 'error',
          other: 'cancelled',
        }[typedCancelledType];

        await this.emitTodosUpdated(agentId, sessionId);
        await this.notifyCancelledTodo(
          agentId,
          sessionId,
          updatedItem.content,
          updatedItem.cancelledReason ?? trimmedCancellationReason!,
          updatedItem.cancelledType ?? typedCancelledType
        );

        return this.createSuccessResult(
          {
            todoId: updatedItem.id,
            content: updatedItem.content,
            status: updatedItem.status,
            cancelledType: updatedItem.cancelledType,
            cancelledReason: updatedItem.cancelledReason,
          },
          'system',
          `Marked todo as ${typeLabel}: "${updatedItem.content}"\nReason: ${updatedItem.cancelledReason}`
        );
      }

      // Handle completion with proof
      const proof = await this.resolveProof(
        agentId,
        sessionId,
        proofExecutionId!,
        proofImageAssetUri!,
        proofBoundingBox,
        proofCaption,
        undefined,
        undefined,
        windowId
      );

      if (!proof.proof) {
        return this.createErrorResult(
          proof.error ||
            `Could not find tool execution '${toolExecutionId}' for proof. Ensure the ID is correct.`,
          { windowId: 'system' }
        );
      }

      const updatedItem = await this.todoService.markTodoDone(
        agentId,
        sessionId,
        todoId,
        proof.proof,
        trimmedCompletionSummary!,
        notes
      );

      if (!updatedItem) {
        return this.createErrorResult(`Failed to update todo '${todoId}'`);
      }

      await this.emitTodosUpdated(agentId, sessionId);

      const proofSummary = `Tool: ${proof.proof.displayName || proof.proof.toolName} (${proof.proof.id})`;
      const proofFrameSummary = proof.proof.framePath
        ? `\nScreenshot: ${proof.proof.framePath}`
        : '';
      await this.notifyProofBackedTodoCompleted(
        agentId,
        sessionId,
        updatedItem.content,
        trimmedCompletionSummary!,
        proofSummary,
        proof.proof.framePath
      );

      return this.createSuccessResult(
        {
          todoId: updatedItem.id,
          content: updatedItem.content,
          status: updatedItem.status,
          completionSummary: updatedItem.completionSummary,
          proof: {
            id: proof.proof.id,
            toolName: proof.proof.toolName,
            displayName: proof.proof.displayName,
            framePath: proof.proof.framePath,
          },
        },
        'system',
        `Marked todo as completed: "${updatedItem.content}"\nProof: ${proofSummary}${proofFrameSummary}`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to mark todo as done: ${errorMessage}`, {
        windowId: 'system',
      });
    }
  }

  private async notifyProofBackedTodoCompleted(
    agentId: string,
    sessionId: string,
    todoContent: string,
    completionSummary: string,
    proofLabel: string,
    framePath?: string
  ): Promise<void> {
    if (!this.notifyTodoCompleted) {
      return;
    }

    try {
      let notificationFramePath = framePath;
      if (
        notificationFramePath &&
        !NOTIFICATION_IMAGE_EXTENSIONS.has(path.extname(notificationFramePath).toLowerCase())
      ) {
        notificationFramePath = await ensureSyntheticNonImageProofImage({
          sessionPath: this.todoService.getSessionPath(agentId, sessionId),
          agentId,
          sessionId,
          sourcePath: notificationFramePath,
        });
      }
      await this.notifyTodoCompleted({
        agentId,
        sessionId,
        todoContent,
        completionSummary,
        proofLabel,
        imageUrl: this.getNotificationImageUrl(notificationFramePath, agentId, sessionId),
      });
    } catch (error) {
      console.warn('[TodoTool] Failed to send todo completion notification:', error);
    }
  }

  private async notifyCancelledTodo(
    agentId: string,
    sessionId: string,
    todoContent: string,
    cancelledReason: string,
    cancelledType?: string
  ): Promise<void> {
    if (!this.notifyTodoCancelled) {
      return;
    }

    try {
      await this.notifyTodoCancelled({
        agentId,
        sessionId,
        todoContent,
        cancelledReason,
        cancelledType,
      });
    } catch (error) {
      console.warn('[TodoTool] Failed to send todo cancellation notification:', error);
    }
  }

  private getNotificationImageUrl(
    framePath?: string,
    agentId?: string,
    sessionId?: string
  ): string | undefined {
    if (!framePath) {
      return undefined;
    }

    const trimmed = framePath.trim();
    if (
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('/session-assets/')
    ) {
      return trimmed;
    }

    if (path.isAbsolute(trimmed) && fs.existsSync(trimmed) && agentId && sessionId) {
      const sessionPath = this.todoService.getSessionPath(agentId, sessionId);
      const relativeToSession = path.relative(sessionPath, trimmed);
      if (
        relativeToSession &&
        !relativeToSession.startsWith('..') &&
        !path.isAbsolute(relativeToSession)
      ) {
        const globalSessionPath = path.join(PathManager.getUserDataPath(), 'sessions', sessionId);
        const scope =
          path.resolve(sessionPath) === path.resolve(globalSessionPath) ? 'sessions' : agentId;
        return `/session-assets/${encodeURIComponent(scope)}/${encodeURIComponent(sessionId)}/${relativeToSession
          .split(path.sep)
          .map(segment => encodeURIComponent(segment))
          .join('/')}`;
      }
      const extension = path.extname(trimmed) || '.png';
      const filename = `todo-proof-${Date.now()}${extension}`;
      const relativeSegments = ['assets', 'notifications', filename];
      const destination = path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId,
        'sessions',
        sessionId,
        ...relativeSegments
      );
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(trimmed, destination);
      return `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/${relativeSegments
        .map(segment => encodeURIComponent(segment))
        .join('/')}`;
    }

    return undefined;
  }

  private isTransientToolWaitingReason(reason: string): boolean {
    const normalized = reason.trim();
    return (
      TRANSIENT_TOOL_STATE_REASON_PATTERN.test(normalized) &&
      !CONCRETE_IMPOSSIBLE_REASON_PATTERN.test(normalized)
    );
  }

  private isVagueCancellationReason(reason: string): boolean {
    return VAGUE_CANCELLATION_REASON_PATTERN.test(reason.trim().replace(/\s+/g, ' '));
  }

  private isRepairableRuntimeBlockerCancellation(
    reason: string,
    todoContent: string,
    cancelledType?: string
  ): boolean {
    if (cancelledType === 'no_longer_needed') {
      return false;
    }
    const combined = `${todoContent}\n${reason}`.trim();
    return (
      REPAIRABLE_BLOCKER_CONTEXT_PATTERN.test(combined) &&
      REPAIRABLE_BLOCKER_STATE_PATTERN.test(combined)
    );
  }

  private async emitTodosUpdated(agentId: string, sessionId: string): Promise<void> {
    try {
      const items = await this.todoService.list(agentId, sessionId);
      const summary = await this.todoService.getSummary(agentId, sessionId);
      const chatOrchestratorModule =
        (await import('../../../../chat/chat-orchestrator-service')) as unknown as {
          emitEventToSession?: (targetSessionId: string, event: Record<string, unknown>) => boolean;
        };
      const emitEventToSession = chatOrchestratorModule.emitEventToSession;
      if (typeof emitEventToSession !== 'function') {
        return;
      }
      emitEventToSession(sessionId, {
        type: 'todos_updated',
        data: {
          items,
          todos: items,
          pendingCount: summary.pending,
          summary,
        },
      });
    } catch (error) {
      console.warn('⚠️ [TodoTool] Failed to emit todos_updated event:', error);
    }
  }

  private async viewTodos(
    agentId: string,
    sessionId: string,
    statusFilter?: string,
    includeProofs?: boolean
  ): Promise<CallToolResult> {
    const shouldIncludeProofs = includeProofs !== false;

    try {
      let items = await this.todoService.list(agentId, sessionId);
      const summary = await this.todoService.getSummary(agentId, sessionId);

      if (statusFilter) {
        if (statusFilter === 'unresolved') {
          items = items.filter(
            i => i.status === 'pending' || i.status === 'in_progress' || i.status === 'processing'
          );
        } else if (statusFilter === 'resolved') {
          items = items.filter(i => i.status === 'completed' || i.status === 'cancelled');
        } else {
          items = items.filter(i => i.status === statusFilter);
        }
      }

      const formattedItems = items.map(item => this.formatTodoItem(item, shouldIncludeProofs));

      const statusSymbols: Record<SessionTodoItemStatus, string> = {
        pending: '○',
        processing: '◔',
        in_progress: '◐',
        completed: '●',
        cancelled: '✗',
      };

      const todoListText =
        items.length === 0
          ? '(No todos matching filter)'
          : items
              .map((item, idx) => {
                const symbol = statusSymbols[item.status];
                const typeLabel = item.type === 'message' ? '[msg]' : '[todo]';
                let line = `${idx + 1}. ${symbol} ${typeLabel} [${item.status}] ${item.content}`;
                line += ` (id: ${item.id})`;

                if (item.status === 'completed' && item.proof && shouldIncludeProofs) {
                  const isManualUserCompletion =
                    item.proof.toolName === 'user_action' ||
                    item.proof.id.startsWith('user-completed-');
                  if (isManualUserCompletion) {
                    line += '\n   Completed manually by user (no captured proof artifact)';
                  } else {
                    const proofSummary = `Tool: ${item.proof.displayName || item.proof.toolName} (${item.proof.id})`;
                    line += `\n   Proof: ${proofSummary}`;
                    if (item.proof.framePath) {
                      line += `\n   Screenshot: ${item.proof.framePath}`;
                    }
                  }
                } else if (
                  item.status === 'cancelled' &&
                  (item.cancelledReason || item.reasonNotPossible)
                ) {
                  line += `\n   Reason: ${item.cancelledReason || item.reasonNotPossible}`;
                }

                return line;
              })
              .join('\n');

      const summaryText = `\nSummary: ${summary.total} total | ${summary.pending} pending | ${summary.inProgress} in progress | ${summary.completed} completed | ${summary.cancelled} cancelled`;

      const todoItems = items.filter(i => i.type === 'todo');
      const unresolvedTodos = todoItems.filter(
        i => i.status === 'pending' || i.status === 'in_progress'
      );
      const canFinalizeText =
        unresolvedTodos.length === 0
          ? '\n✓ All todos resolved - session can be finalized'
          : `\n⚠ ${unresolvedTodos.length} unresolved todo(s) - must complete before finalizing`;

      return this.createSuccessResult(
        {
          items: formattedItems,
          summary,
          canFinalize: unresolvedTodos.length === 0,
        },
        'system',
        `Todo List:\n${todoListText}${summaryText}${canFinalizeText}`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to view todos: ${errorMessage}`, {
        windowId: 'system',
      });
    }
  }

  private async resolveProof(
    agentId: string,
    sessionId: string,
    executionId: string,
    imageAssetUri: string,
    boundingBox?: { x: number; y: number; width: number; height: number },
    caption?: string,
    fallbackDisplayName?: string,
    fallbackToolName?: string,
    fallbackWindowId?: string
  ): Promise<ProofResolutionResult> {
    try {
      const conversation = await this.chatHistoryService.getConversationById(sessionId, agentId);
      const executions = Array.isArray(conversation?.toolExecutions)
        ? (conversation.toolExecutions as any[])
        : [];
      const execution = this.resolveProofExecution(executions, executionId);

      if (!execution) {
        return { proof: null };
      }

      const executionStatus = execution.toolExecutionContext?.status;
      const executionMeta = (execution.metadata as Record<string, unknown> | undefined) || {};
      const isExecutingMeta = executionMeta.isExecuting === true;
      const rawContent = typeof execution.result === 'string' ? execution.result : '';

      // Do not allow placeholder tool executions (still running / awaiting approval) as todo proof.
      if (
        executionStatus === 'pending' ||
        executionStatus === 'executing' ||
        isExecutingMeta ||
        rawContent === 'PENDING_EXECUTION' ||
        rawContent === 'PENDING_APPROVAL'
      ) {
        const statusLabel =
          executionStatus === 'pending'
            ? 'pending approval'
            : executionStatus === 'executing'
              ? 'still executing'
              : isExecutingMeta || rawContent === 'PENDING_EXECUTION'
                ? 'still executing'
                : rawContent === 'PENDING_APPROVAL'
                  ? 'pending approval'
                  : 'not completed';
        return {
          proof: null,
          error: `Tool execution '${executionId}' is ${statusLabel}. Wait for it to finish before using it as proof.`,
        };
      }

      const meta = (execution as any)._meta || {};
      const metadata = (execution.metadata as Record<string, unknown> | undefined) || {};
      const timestamp =
        execution.timestamp instanceof Date
          ? execution.timestamp.getTime()
          : new Date(execution.timestamp).getTime();
      const executionFramePath = resolveProofFramePath(execution as Record<string, unknown>);
      const localImagePath = this.resolveSessionImageAssetPath(imageAssetUri, agentId, sessionId);
      if (!localImagePath) {
        return {
          proof: null,
          error: 'The explicit proof image is missing or outside this session.',
        };
      }
      const executionLocalImagePath = executionFramePath
        ? this.resolveSessionImageAssetPath(executionFramePath, agentId, sessionId)
        : undefined;
      if (
        !executionLocalImagePath ||
        path.resolve(executionLocalImagePath) !== path.resolve(localImagePath)
      ) {
        return {
          proof: null,
          error: `Image proof '${imageAssetUri}' was not emitted by tool execution '${executionId}'.`,
        };
      }
      let framePath = imageAssetUri;
      try {
        if (await isEffectivelyBlackProofImage(localImagePath)) {
          return { proof: null, error: 'The explicit proof image is effectively black.' };
        }
        if (boundingBox) {
          const croppedPath = await cropProofImage({
            sourcePath: localImagePath,
            sessionPath: this.todoService.getSessionPath(agentId, sessionId),
            boundingBox,
          });
          framePath = this.getNotificationImageUrl(croppedPath, agentId, sessionId) ?? '';
          if (!framePath) {
            return { proof: null, error: 'Failed to create a session-scoped proof crop.' };
          }
        }
      } catch (error) {
        return {
          proof: null,
          error: `Failed to inspect explicit proof image: ${error instanceof Error ? error.message : String(error)}`,
        };
      }

      const streamId =
        meta?.latestFrame?.streamId ||
        meta?.afterFrame?.streamId ||
        meta?.streamId ||
        meta?.windowId ||
        (metadata.windowId as string | undefined) ||
        fallbackWindowId;

      return {
        proof: {
          id: execution.id || executionId,
          toolName: execution.toolName || fallbackToolName || 'unknown_tool',
          displayName:
            execution.presentation.displayName ||
            (metadata.displayName as string | undefined) ||
            fallbackDisplayName,
          timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
          description: caption || (metadata.description as string | undefined) || undefined,
          success: execution.isError === true ? false : true,
          framePath,
          sourceFramePath: imageAssetUri,
          boundingBox,
          streamId,
        },
      };
    } catch (error) {
      console.warn('[TodoTool] Failed to resolve proof from toolExecutionId:', executionId, error);
      return { proof: null };
    }
  }

  private resolveSessionImageAssetPath(
    imageAssetUri: string,
    agentId: string,
    sessionId: string
  ): string | undefined {
    const sessionPath = this.todoService.getSessionPath(agentId, sessionId);
    if (path.isAbsolute(imageAssetUri)) {
      const resolvedCandidate = path.resolve(imageAssetUri);
      const resolvedSessionPath = path.resolve(sessionPath);
      if (
        (resolvedCandidate === resolvedSessionPath ||
          resolvedCandidate.startsWith(`${resolvedSessionPath}${path.sep}`)) &&
        fs.existsSync(resolvedCandidate)
      ) {
        return resolvedCandidate;
      }
    }

    const aglitAliasMatch = imageAssetUri.match(
      /^~\/\.aglit-ai\/sessions\/([^/]+)\/(.+)$/
    );
    if (aglitAliasMatch) {
      const [, rawSessionId, rawRest] = aglitAliasMatch;
      if (decodeURIComponent(rawSessionId) !== sessionId) return undefined;
      const aliasRest = rawRest
        .split('/')
        .map(segment => decodeURIComponent(segment))
        .filter(Boolean);
      const aliasPath = path.join(sessionPath, ...aliasRest);
      return fs.existsSync(aliasPath) ? aliasPath : undefined;
    }

    const match = imageAssetUri.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
    if (!match) return undefined;
    const [, rawAgentId, rawSessionId, rawRest] = match;
    const assetAgentId = decodeURIComponent(rawAgentId);
    const assetSessionId = decodeURIComponent(rawSessionId);
    if ((assetAgentId !== agentId && assetAgentId !== 'sessions') || assetSessionId !== sessionId) {
      return undefined;
    }
    const rest = rawRest
      .split('/')
      .map(segment => decodeURIComponent(segment))
      .filter(Boolean);
    const localPath = path.join(sessionPath, ...rest);
    return fs.existsSync(localPath) ? localPath : undefined;
  }

  private resolveProofExecution(executions: any[], executionId: string): any | undefined {
    const direct = executions.find(execution => execution?.id === executionId);
    if (!direct) {
      return undefined;
    }

    const referencedIds = new Set<string>();
    collectReferencedExecutionIds(direct, referencedIds);
    referencedIds.delete(executionId);

    for (const referencedId of referencedIds) {
      const referenced = executions.find(execution => execution?.id === referencedId);
      if (referenced) {
        return referenced;
      }
    }

    return direct;
  }

  private formatTodoItem(item: SessionTodoItem, includeProofs: boolean): Record<string, unknown> {
    const formatted: Record<string, unknown> = {
      id: item.id,
      content: item.content,
      status: item.status,
      type: item.type || 'message',
      order: item.order,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };

    if (item.completedAt) {
      formatted.completedAt = item.completedAt;
    }

    if (item.metadata?.notes) {
      formatted.notes = item.metadata.notes;
    }

    if (item.status === 'cancelled') {
      if (item.cancelledType) {
        formatted.cancelledType = item.cancelledType;
      }
      if (item.cancelledReason || item.reasonNotPossible) {
        formatted.cancelledReason = item.cancelledReason || item.reasonNotPossible;
        formatted.reasonNotPossible = item.cancelledReason || item.reasonNotPossible;
      }
    }

    if (item.status === 'completed' && item.proof && includeProofs) {
      formatted.proof = {
        id: item.proof.id,
        toolName: item.proof.toolName,
        displayName: item.proof.displayName,
        description: item.proof.description,
        timestamp: item.proof.timestamp,
        framePath: item.proof.framePath,
      };
    }

    return formatted;
  }
}
