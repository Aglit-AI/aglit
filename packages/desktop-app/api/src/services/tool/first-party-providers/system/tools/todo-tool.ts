import type {
  CallToolResult,
  P1TodoInput,
  TodoAddInput,
  TodoMarkDoneInput,
  TodoViewInput,
  SessionTodoItem,
  SessionTodoItemStatus,
  SessionTodoProof,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

import { deliverAssistantTimelineMessage } from '../../../../chat/assistant-message-delivery';
import { ChatHistoryService } from '../../../../chat/chat-history-service';
import { SessionTodoService } from '../../../../chat/session-todo-service';
import { PathManager } from '../../../../../utils/path-manager';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { normalizeProofBoundingBox } from '../../../proof-image-quality';
import { readTerminalProofQualityWarnings } from '../../../terminal-proof-quality';
import { resolveProofMedia } from '../../../proof-media-service';
import { captureToolPreviewImage } from '../../../../agent/approval-notification-preview';
import type { CompletionProofVerdict } from '../../../../task/completion-proof-verifier';

// All valid actions for p1_todo
type TodoAction = 'add' | 'mark_done' | 'view';

type ProofResolutionResult =
  | { proof: SessionTodoProof & { assetUri: string }; error?: undefined }
  | { proof: null; error?: string };

type TodoCompletionDetails = {
  agentId: string;
  sessionId: string;
  todoId: string;
  todoContent: string;
  completionSummary: string;
  assetUri: string;
  mimeType?: string;
  thumbnailAssetUri?: string;
  imageUrl?: string;
};

type TodoProofReviewer = (details: TodoCompletionDetails) => Promise<CompletionProofVerdict | void>;
type TodoCompletedNotifier = (
  details: Omit<TodoCompletionDetails, 'assetUri'> & { assetUri?: string }
) => Promise<void>;

type TodoCancelledNotifier = (details: {
  agentId: string;
  sessionId: string;
  todoId: string;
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

const AGENT_RESOLUTION_BLOCKER_PATTERN =
  /\b(?:agent (?:is )?not (?:registered|found)|unregistered agent|missing agent registration|agent (?:lookup|resolution|binding)|session(?:'s)? bound agent)\b/i;

const VAGUE_CANCELLATION_REASON_PATTERN =
  /^(?:because\s+)?(?:placeholder|reason placeholder|cancelled|canceled|cancelled reason|canceled reason|n\/a|na|none|unknown|not applicable|no reason|todo cancelled|todo canceled|other|error)$/i;

const VISUAL_PRODUCT_OUTCOME_PATTERN =
  /\b(full[ -]?screen|ui|user interface|visual|screen|screenshot|mobile|iphone|android|desktop|browser|web|page|route|dialog|modal|form|layout|styling|stream|window|widget|thumbnail|image|frame|flicker)\b/i;

const TIME_VARYING_OUTCOME_PATTERN =
  /\b(flicker|flickering|jump|jumps|reorder|re-?mount|reconnect|animation|streaming)\b/i;

const TERMINAL_PROOF_ASSET_PATTERN =
  /(?:^|\/)(?:terminals?|terminal-assets?)(?:\/|$)|(?:^|\/)terminal-(?:snapshot|capture|proof)[^/]*\.(?:png|jpe?g|webp)$/i;

const FOCUSED_PREVIEW_OUTCOME_PATTERN = /\b(metadata|preview|thumbnail)\b/i;
const MAX_FOCUSED_PREVIEW_CROP_AREA = 0.7;

export const requiresRenderedProductProof = (todoContent: string): boolean =>
  VISUAL_PRODUCT_OUTCOME_PATTERN.test(todoContent.trim());

export const requiresTimeVaryingVideoProof = (todoContent: string): boolean =>
  TIME_VARYING_OUTCOME_PATTERN.test(todoContent.trim());

export const isTerminalProofAsset = (imageAssetUri: string, localImagePath: string): boolean =>
  TERMINAL_PROOF_ASSET_PATTERN.test(imageAssetUri) ||
  TERMINAL_PROOF_ASSET_PATTERN.test(localImagePath.split(path.sep).join('/'));

export const requiresFocusedPreviewCrop = (todoContent: string): boolean =>
  FOCUSED_PREVIEW_OUTCOME_PATTERN.test(todoContent.trim());

export const isFocusedPreviewCrop = (boundingBox?: {
  x: number;
  y: number;
  width: number;
  height: number;
}): boolean =>
  Boolean(boundingBox && boundingBox.width * boundingBox.height <= MAX_FOCUSED_PREVIEW_CROP_AREA);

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

const meaningfulExecutionResult = (value: unknown): boolean => {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.some(meaningfulExecutionResult);
  const record = asRecord(value);
  return Boolean(
    record &&
    Object.entries(record).some(
      ([key, entry]) =>
        !['success', 'action', 'isError', 'toolReason', '_meta'].includes(key) &&
        meaningfulExecutionResult(entry)
    )
  );
};

const auditedExecutionResult = (execution: ToolExecutionRecord): unknown => {
  const fullToolData = asRecord((execution as unknown as Record<string, unknown>).fullToolData);
  const response = asRecord(fullToolData?.response);
  const candidates = [
    execution.result,
    asRecord(response?._meta)?.result,
    execution.metadata?.result,
  ];
  return candidates.find(meaningfulExecutionResult);
};

const normalizeTodoAddItem = (item: unknown): string | null => {
  if (typeof item !== 'string') return null;
  const trimmed = item.trim();
  return trimmed.length > 0 ? trimmed : null;
};

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

/**
 * Unified tool for session todo management
 * Actions: add, mark_done, view
 */
export class TodoTool extends BaseTool {
  constructor(
    private todoService: SessionTodoService,
    private chatHistoryService: ChatHistoryService,
    private reviewTodoCompletionProof?: TodoProofReviewer,
    private notifyTodoCancelled?: TodoCancelledNotifier,
    private notifyTodoCompleted?: TodoCompletedNotifier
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
      case 'mark_done':
        return this.markDone(agentId, sessionId, args as TodoMarkDoneInput);
      case 'view': {
        const viewArgs = args as TodoViewInput;
        return this.viewTodos(agentId, sessionId, viewArgs.statusFilter);
      }
      default: {
        return assertNever(normalizedAction as never);
      }
    }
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
      return this.createErrorResult('No valid todo items provided. Use non-empty strings.', {
        windowId: 'system',
      });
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
    const proofAssetUri = pickFirstNonEmptyString(
      explicitProof?.assetUri,
      explicitProof?.imageAssetUri
    );
    const proofFilePath = pickFirstNonEmptyString(explicitProof?.filePath);
    const proofToolExecutionId = pickFirstNonEmptyString(explicitProof?.toolExecutionId);
    const proofReference = proofFilePath || proofAssetUri;
    const proofMimeType = pickFirstNonEmptyString(explicitProof?.mimeType);
    const proofThumbnailAssetUri = pickFirstNonEmptyString(explicitProof?.thumbnailAssetUri);
    const proofCaption = pickFirstNonEmptyString(explicitProof?.caption);
    const proofBoundingBox = normalizeProofBoundingBox(explicitProof?.boundingBox);
    const hasMediaProof = Boolean(proofReference || proofToolExecutionId);
    const hasCancellation = typeof cancelledType === 'string' && cancelledType.trim().length > 0;
    const trimmedCancellationReason = cancelledReason?.trim();
    const trimmedCompletionSummary = completionSummary?.trim();

    if (explicitProof && explicitProof.boundingBox !== undefined && !proofBoundingBox) {
      return this.createErrorResult(
        'proof.boundingBox must define a positive normalized area fully inside the image.',
        { windowId: 'system' }
      );
    }
    if (explicitProof && !proofReference && !proofToolExecutionId) {
      return this.createErrorResult(
        'proof.filePath, proof.assetUri, or proof.toolExecutionId is required when evidence is supplied.',
        {
          windowId: 'system',
        }
      );
    }
    if (proofFilePath && (proofAssetUri || !path.isAbsolute(proofFilePath))) {
      return this.createErrorResult('Supply one absolute proof.filePath or one proof.assetUri.', {
        windowId: 'system',
      });
    }
    if (proofToolExecutionId && proofReference) {
      return this.createErrorResult(
        'Supply one proof.filePath, proof.assetUri, or proof.toolExecutionId.',
        { windowId: 'system' }
      );
    }
    if (proofAssetUri && !proofAssetUri.startsWith('/session-assets/')) {
      return this.createErrorResult(
        'proof.assetUri must be an agent/session-scoped /session-assets/... media URI.',
        { windowId: 'system' }
      );
    }
    if (
      proofAssetUri &&
      !proofAssetUri.startsWith(
        `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/`
      )
    ) {
      return this.createErrorResult(
        'New todo completion proof must use the exact agent/session-scoped asset URI. Shared /session-assets/sessions/... and other agent or session scopes are not accepted.',
        { windowId: 'system' }
      );
    }
    if (proofThumbnailAssetUri && !proofThumbnailAssetUri.startsWith('/session-assets/')) {
      return this.createErrorResult(
        'proof.thumbnailAssetUri must be an agent/session-scoped /session-assets/... image URI.',
        { windowId: 'system' }
      );
    }

    const actionCount = [hasMediaProof, hasCancellation].filter(Boolean).length;

    if (actionCount > 1) {
      return this.createErrorResult('Provide only ONE of: proof or cancelledType', {
        windowId: 'system',
      });
    }

    if (!hasCancellation && !trimmedCompletionSummary) {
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
        !hasCancellation &&
        !hasMediaProof &&
        requiresRenderedProductProof(existingTodo.content)
      ) {
        return this.createErrorResult(
          requiresTimeVaryingVideoProof(existingTodo.content)
            ? 'This visual todo needs a fresh screen recording attached as proof before completion.'
            : 'This visual todo needs a fresh rendered screenshot or video attached as proof before completion.',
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
          updatedItem.id,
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
      const proof = proofToolExecutionId
        ? await this.resolveExecutionProof(
            agentId,
            sessionId,
            todoId,
            proofToolExecutionId,
            existingTodo.content,
            new Date(existingTodo.createdAt).getTime(),
            proofBoundingBox,
            proofCaption
          )
        : hasMediaProof
          ? await this.resolveProof(
              agentId,
              sessionId,
              proofReference!,
              existingTodo.content,
              new Date(existingTodo.createdAt).getTime(),
              proofBoundingBox,
              proofCaption,
              proofMimeType,
              proofThumbnailAssetUri
            )
          : { proof: null, error: undefined };

      if (hasMediaProof && !proof.proof) {
        return this.createErrorResult(
          proof.error || 'Could not validate the session-scoped proof media.',
          { windowId: 'system' }
        );
      }

      const proofVerification =
        !proofFilePath && proof.proof && proof.proof.toolName !== 'file_review'
          ? await this.notifyProofBackedTodoCompleted(
              agentId,
              sessionId,
              existingTodo.id,
              existingTodo.content,
              trimmedCompletionSummary!,
              proof.proof
            )
          : undefined;
      if (proofVerification && proofVerification.verdict !== 'pass') {
        return this.createErrorResult(
          `Todo proof was not accepted (${proofVerification.verdict}): ${proofVerification.reason}`,
          { windowId: 'system' }
        );
      }

      const updatedItem = await this.todoService.markTodoDone(
        agentId,
        sessionId,
        todoId,
        proof.proof ?? undefined,
        trimmedCompletionSummary!,
        notes
      );

      if (!updatedItem) {
        return this.createErrorResult(`Failed to update todo '${todoId}'`);
      }

      await this.emitTodosUpdated(agentId, sessionId);

      const proofSummary = proof.proof?.description || 'Visual proof';
      const proofImagePath =
        proof.proof?.thumbnailAssetUri ||
        proof.proof?.framePath ||
        (proof.proof?.mimeType?.startsWith('image/') ? proof.proof?.assetUri : undefined);
      const completedTodoProofItem = {
        id: updatedItem.id,
        content: updatedItem.content,
        completionSummary: trimmedCompletionSummary!,
        ...(proof.proof?.displayName || proof.proof?.toolName
          ? { proofLabel: proof.proof?.displayName || proof.proof?.toolName }
          : {}),
        proofAssetPath: proof.proof?.assetUri,
        ...(proof.proof?.mimeType ? { proofMimeType: proof.proof?.mimeType } : {}),
        ...(proofImagePath ? { proofImagePath } : {}),
      };
      try {
        const deliveredTimeline = deliverAssistantTimelineMessage({
          agentId,
          sessionId,
          content: `✅ ${updatedItem.content}\n${trimmedCompletionSummary!}`,
          source: 'todo_completed',
          metadata: {
            todoId: updatedItem.id,
            todoContent: updatedItem.content,
            completionSummary: trimmedCompletionSummary!,
            ...(proof.proof ? { completedTodoProofItems: [completedTodoProofItem] } : {}),
          },
          proof: proof.proof
            ? {
                assetUri: proof.proof?.assetUri,
                mimeType: proof.proof?.mimeType,
                thumbnailAssetUri: proofImagePath,
                caption: updatedItem.content,
              }
            : undefined,
        });
        if (!deliveredTimeline) {
          throw new Error('Completion timeline delivery returned no persisted card.');
        }
      } catch (timelineError) {
        await this.todoService.reopenTodo(
          agentId,
          sessionId,
          updatedItem.id,
          'Completion timeline delivery failed before notification.',
          updatedItem.completedAt
        );
        await this.emitTodosUpdated(agentId, sessionId);
        throw timelineError;
      }

      try {
        await this.notifyTodoCompleted?.({
          agentId,
          sessionId,
          todoId: updatedItem.id,
          todoContent: updatedItem.content,
          completionSummary: trimmedCompletionSummary!,
          assetUri: proof.proof?.assetUri,
          mimeType: proof.proof?.mimeType,
          thumbnailAssetUri: proof.proof?.thumbnailAssetUri,
          imageUrl: proofImagePath,
        });
      } catch (notificationError) {
        console.warn(
          '[TodoTool] Completion persisted and timeline delivered, but notification delivery failed:',
          notificationError
        );
      }

      const persistedStatus = updatedItem.status;
      const persistedProof = updatedItem.proof;
      return this.createSuccessResult(
        {
          todoId: updatedItem.id,
          content: updatedItem.content,
          completionSummary: updatedItem.completionSummary,
          ...(persistedProof
            ? {
                proof: {
                  ...persistedProof,
                  imageAssetUri: persistedProof.framePath,
                },
              }
            : {}),
          ...(proofVerification ? { proofVerification } : {}),
          status: persistedStatus,
        },
        'system',
        [
          persistedStatus === 'completed'
            ? `Marked todo as completed: "${updatedItem.content}"`
            : `Todo remains ${persistedStatus}: "${updatedItem.content}"`,
          persistedProof
            ? `Proof: ${persistedProof.description || proofSummary}\nAsset: ${persistedProof.assetUri}`
            : undefined,
          proofVerification?.verdict === 'pass'
            ? `Verifier accepted proof: ${proofVerification.reason}`
            : proofVerification
              ? `Proof review ${proofVerification.verdict}: ${proofVerification.reason}.`
              : undefined,
        ]
          .filter(Boolean)
          .join('\n')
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
    todoId: string,
    todoContent: string,
    completionSummary: string,
    proof: SessionTodoProof & { assetUri: string }
  ): Promise<CompletionProofVerdict> {
    if (!this.reviewTodoCompletionProof) {
      return {
        verdict: 'error',
        reason: 'Completion proof review is unavailable.',
        missingEvidence: [],
      };
    }

    try {
      const verdict = await this.reviewTodoCompletionProof({
        agentId,
        sessionId,
        todoId,
        todoContent,
        completionSummary,
        assetUri: proof.assetUri,
        mimeType: proof.mimeType,
        thumbnailAssetUri: proof.thumbnailAssetUri,
        imageUrl: proof.thumbnailAssetUri || proof.framePath,
      });
      return (
        verdict ?? {
          verdict: 'error',
          reason: 'Completion proof review returned no verdict.',
          missingEvidence: [],
        }
      );
    } catch (error) {
      console.warn('[TodoTool] Pre-completion proof review failed:', error);
      return {
        verdict: 'error',
        reason: `Completion proof review failed: ${error instanceof Error ? error.message : String(error)}`,
        missingEvidence: [],
      };
    }
  }

  private async notifyCancelledTodo(
    agentId: string,
    sessionId: string,
    todoId: string,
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
        todoId,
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
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return trimmed;
    }

    if (trimmed.startsWith('/session-assets/')) {
      if (!agentId || !sessionId) return undefined;
      const localImagePath = this.resolveSessionImageAssetPath(trimmed, agentId, sessionId);
      return localImagePath
        ? this.getNotificationImageUrl(localImagePath, agentId, sessionId)
        : undefined;
    }

    if (path.isAbsolute(trimmed) && fs.existsSync(trimmed) && agentId && sessionId) {
      const sessionPath = this.todoService.getSessionPath(agentId, sessionId);
      const globalSessionPath = path.join(PathManager.getUserDataPath(), 'sessions', sessionId);
      const relativeToGlobalSession = path.relative(globalSessionPath, trimmed);
      if (
        relativeToGlobalSession &&
        !relativeToGlobalSession.startsWith('..') &&
        !path.isAbsolute(relativeToGlobalSession)
      ) {
        return `/session-assets/sessions/${encodeURIComponent(sessionId)}/${relativeToGlobalSession
          .split(path.sep)
          .map(segment => encodeURIComponent(segment))
          .join('/')}`;
      }
      const relativeToSession = path.relative(sessionPath, trimmed);
      if (
        relativeToSession &&
        !relativeToSession.startsWith('..') &&
        !path.isAbsolute(relativeToSession)
      ) {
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
    if (AGENT_RESOLUTION_BLOCKER_PATTERN.test(combined)) {
      return true;
    }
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
    statusFilter?: string
  ): Promise<CallToolResult> {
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

      const formattedItems = items.map(item => this.formatTodoItem(item));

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

                if (item.proof) {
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
                }
                if (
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

      const viewResult = {
        items: formattedItems,
        summary,
        canFinalize: unresolvedTodos.length === 0,
      };
      const result = this.createSuccessResult(
        viewResult,
        'system',
        `Todo List:\n${todoListText}${summaryText}${canFinalizeText}`
      );
      return {
        ...result,
        structuredContent: {
          action: 'view',
          success: true,
          ...viewResult,
        },
      };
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
    proofReference: string,
    todoContent: string,
    todoCreatedAt: number,
    boundingBox?: { x: number; y: number; width: number; height: number },
    caption?: string,
    mimeType?: string,
    thumbnailAssetUri?: string,
    auditedExecution?: ToolExecutionRecord
  ): Promise<ProofResolutionResult> {
    let assetUri = proofReference;
    const filePath = proofReference.startsWith('/session-assets/') ? undefined : proofReference;
    try {
      const resolveMedia = () =>
        resolveProofMedia({
          agentId,
          sessionId,
          agentSessionPath: this.todoService.getSessionPath(agentId, sessionId),
          assetUri,
          mimeType,
          thumbnailAssetUri,
          boundingBox,
          allowLegacySharedStorageFallback: false,
        });
      let resolved = filePath ? undefined : await resolveMedia();
      if (!filePath && !resolved?.proof) {
        return {
          proof: null,
          error:
            resolved?.error?.replace('outside this agent session', 'outside this session') ||
            'The proof asset is missing or outside this session.',
        };
      }
      let proofTimestamp = Date.now();
      // Explicit local files are ordinary attachments, not historical tool receipts.
      // Scoped legacy asset references retain their existing provenance checks.
      if (!filePath && !auditedExecution) {
        const allTodos =
          typeof this.todoService.list === 'function'
            ? await this.todoService.list(agentId, sessionId)
            : [];
        const reusedBy = allTodos.find(
          item => !filePath && item.status === 'completed' && item.proof?.assetUri === assetUri
        );
        if (reusedBy) {
          return {
            proof: null,
            error: `This proof asset already completed unrelated todo '${reusedBy.content}'. Capture fresh proof for this todo.`,
          };
        }
        // Chat detail hydration defaults to the newest 40 tools. Proof provenance
        // must survive later tool calls; search older pages without hydrating the
        // whole session or accepting unaudited assets.
        const loadProofPage = (offset: number) =>
          typeof this.chatHistoryService.getConversationById === 'function'
            ? this.chatHistoryService.getConversationById(sessionId, agentId, {
                includeMessages: false,
                includeToolExecutions: true,
                includeFullToolData: true,
                toolExecutionLimit: 40,
                toolExecutionOffset: offset,
              })
            : Promise.resolve(null);
        const findProof = (page: Awaited<ReturnType<ChatHistoryService['getConversationById']>>) =>
          page?.toolExecutions
            ?.filter(execution => {
              const status = execution.toolExecutionContext?.status;
              const record = execution as unknown as Record<string, unknown>;
              const fullToolData = asRecord(record.fullToolData);
              const request = asRecord(fullToolData?.request);
              const requestParams = asRecord(request?.params);
              const auditedArguments = asRecord(request?.arguments);
              const requestArguments = asRecord(requestParams?.arguments);
              const directInput = asRecord(record.input) ?? asRecord(record.args);
              const hydratedArguments = asRecord(record.arguments);
              const action = pickFirstNonEmptyString(
                directInput?.action,
                hydratedArguments?.action,
                auditedArguments?.action,
                requestArguments?.action,
                asRecord(record.metadata)?.action
              );
              const isProofProducer =
                execution.toolName === 'p1_browser' ||
                execution.toolName === 'p1_desktop' ||
                execution.toolName === 'p1_iphone' ||
                execution.toolName === 'p1_file' ||
                execution.toolName === 'p1_livestream' ||
                execution.toolName === 'view_image' ||
                (execution.toolName === 'p1_terminal' && action === 'snapshot');
              return (
                !execution.isError &&
                status === 'completed' &&
                isProofProducer &&
                (this.valueContainsAssetUri(execution.result, assetUri) ||
                  this.valueContainsAssetUri(execution.metadata, assetUri) ||
                  this.valueContainsAssetUri(fullToolData?.response, assetUri))
              );
            })
            .sort(
              (left, right) =>
                new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime()
            )[0];
        let offset = 0;
        let page = await loadProofPage(offset);
        let proofExecution = findProof(page);
        while (!proofExecution && page?.sessionContext?.hasOlderToolExecutions) {
          const nextOffset = page.sessionContext.nextToolExecutionOffset;
          if (!page.toolExecutions.length || typeof nextOffset !== 'number' || nextOffset <= offset)
            break;
          offset = nextOffset;
          page = await loadProofPage(offset);
          proofExecution = findProof(page);
        }
        if (!proofExecution) {
          return {
            proof: null,
            error:
              'Completion proof must come from a completed proof-producing tool execution in this exact agent/session.',
          };
        }
        proofTimestamp = new Date(proofExecution.timestamp).getTime();
        if (!Number.isFinite(proofTimestamp) || (!filePath && proofTimestamp <= todoCreatedAt)) {
          return {
            proof: null,
            error: 'Completion proof is stale. Capture fresh proof after this todo was created.',
          };
        }
      }
      if (auditedExecution) {
        proofTimestamp = new Date(auditedExecution.timestamp).getTime();
        if (!Number.isFinite(proofTimestamp) || proofTimestamp <= todoCreatedAt) {
          return { proof: null, error: 'Tool execution predates this todo.' };
        }
      }
      if (filePath) {
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) {
          return {
            proof: null,
            error: 'proof.filePath must refer to an existing regular file.',
          };
        }
        const bytes = await fs.promises.readFile(filePath);
        const afterRead = await fs.promises.stat(filePath);
        if (afterRead.mtimeMs !== stat.mtimeMs || afterRead.size !== stat.size) {
          return {
            proof: null,
            error:
              'The file changed while preparing evidence. Inspect it again before attaching it.',
          };
        }
        const digest = createHash('sha256').update(bytes).digest('hex');
        const relative = path.join('proofs', 'files', digest, path.basename(filePath));
        const destination = path.join(
          this.todoService.getSessionPath(agentId, sessionId),
          relative
        );
        await fs.promises.mkdir(path.dirname(destination), { recursive: true });
        await fs.promises.writeFile(destination, bytes);
        assetUri = `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/${relative.split(path.sep).map(encodeURIComponent).join('/')}`;
      }
      resolved ??= await resolveMedia();
      if (!resolved.proof) {
        return {
          proof: null,
          error:
            resolved.error?.replace('outside this agent session', 'outside this session') ||
            'The explicit proof media is missing or outside this session.',
        };
      }
      const media = resolved.proof;
      // File inspection proves the artifact even when its title mentions UI.
      if (!filePath) {
        if (requiresTimeVaryingVideoProof(todoContent) && media.kind !== 'video') {
          return {
            proof: null,
            error:
              'This todo describes a time-varying visual issue, so its primary proof must be a screen recording. Capture a video of the issue and identify the exact frame that shows it. A still image is not sufficient.',
          };
        }
        if (
          requiresRenderedProductProof(todoContent) &&
          media.kind !== 'image' &&
          media.kind !== 'video'
        ) {
          return {
            proof: null,
            error:
              'This todo describes a visual product outcome, so its primary proof must be an image or video. Audio and generic file proof may be used for matching non-visual outcomes.',
          };
        }
        if (
          requiresRenderedProductProof(todoContent) &&
          isTerminalProofAsset(assetUri, media.assetPath)
        ) {
          return {
            proof: null,
            error:
              'This todo describes a visual product outcome, so terminal output or test results cannot be its completion proof. Capture the actual finished UI, screen, page, dialog, form, or app state and use that rendered screenshot instead. Terminal results may remain supporting evidence.',
          };
        }
        if (isTerminalProofAsset(assetUri, media.assetPath)) {
          const qualityWarnings = await readTerminalProofQualityWarnings(media.assetPath);
          if (qualityWarnings.length > 0) {
            return {
              proof: null,
              error:
                'The terminal proof contains an interrupted command, shell continuation prompt, or command error. Produce a clean successful terminal result and capture a fresh compact snapshot before completing this todo.',
            };
          }
        }
        if (requiresFocusedPreviewCrop(todoContent) && !isFocusedPreviewCrop(boundingBox)) {
          return {
            proof: null,
            error:
              'This todo is about metadata, preview, or thumbnail presentation, so a whole-screen frame is not focused enough. Inspect the image and provide proof.boundingBox that crops to the finished preview/thumbnail itself (no more than 70% of the source image area).',
          };
        }
      }

      return {
        proof: {
          id: auditedExecution?.id ?? media.assetUri,
          toolName:
            auditedExecution?.toolName ??
            (filePath && media.kind === 'file'
              ? 'file_review'
              : media.kind === 'image'
                ? 'visual_proof'
                : 'media_proof'),
          displayName:
            auditedExecution?.presentation?.displayName ??
            `${media.kind[0].toUpperCase()}${media.kind.slice(1)} proof`,
          timestamp: proofTimestamp,
          description: caption || (filePath ? `Attached ${filePath}` : undefined),
          success: true,
          framePath: media.thumbnailAssetUri,
          sourceFramePath: media.kind === 'image' ? media.assetUri : undefined,
          assetUri: media.assetUri,
          mimeType: media.mimeType,
          thumbnailAssetUri: media.thumbnailAssetUri,
          boundingBox,
        },
      };
    } catch (error) {
      console.warn('[TodoTool] Failed to resolve media proof:', assetUri, error);
      return {
        proof: null,
        error: `Failed to inspect explicit proof media: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  private async resolveExecutionProof(
    agentId: string,
    sessionId: string,
    todoId: string,
    executionId: string,
    todoContent: string,
    todoCreatedAt: number,
    boundingBox?: { x: number; y: number; width: number; height: number },
    caption?: string
  ): Promise<ProofResolutionResult> {
    let offset = 0;
    let execution: ToolExecutionRecord | undefined;
    while (true) {
      const page = await this.chatHistoryService.getConversationById(sessionId, agentId, {
        includeMessages: false,
        includeToolExecutions: true,
        includeFullToolData: true,
        toolExecutionLimit: 40,
        toolExecutionOffset: offset,
      });
      execution = page?.toolExecutions?.find(item => item.id === executionId);
      if (execution || !page?.sessionContext?.hasOlderToolExecutions) break;
      const nextOffset = page.sessionContext.nextToolExecutionOffset;
      if (!page.toolExecutions.length || typeof nextOffset !== 'number' || nextOffset <= offset)
        break;
      offset = nextOffset;
    }
    if (
      !execution ||
      execution.isError ||
      (execution.toolExecutionContext?.status &&
        execution.toolExecutionContext.status !== 'completed') ||
      execution.metadata?.isExecuting === true
    ) {
      return {
        proof: null,
        error: 'proof.toolExecutionId must name a successful completed tool in this session.',
      };
    }
    if (new Date(execution.timestamp).getTime() <= todoCreatedAt) {
      return { proof: null, error: 'Tool execution predates this todo.' };
    }
    if (asRecord(execution.arguments)?.sensitive_text === true) {
      return {
        proof: null,
        error:
          'A sensitive tool execution cannot be used in a todo notification. Attach a redacted proof instead.',
      };
    }
    const action = asRecord(execution.arguments)?.action;
    if (
      execution.toolName === 'p1_todo' ||
      (execution.toolName === 'p1_system' && action === 'respond_to_user') ||
      (execution.toolName === 'p1_task' && action === 'complete')
    ) {
      return { proof: null, error: 'Completion receipts and task status are not source evidence.' };
    }

    const sessionPath = this.todoService.getSessionPath(agentId, sessionId);
    const scope = `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/`;
    const candidates = new Set<string>();
    const collect = (value: unknown, depth = 0): void => {
      if (depth > 6 || candidates.size >= 30) return;
      if (typeof value === 'string') {
        if (value.startsWith(scope)) candidates.add(value);
        else if (
          path.isAbsolute(value) &&
          value.startsWith(`${path.resolve(sessionPath)}${path.sep}`)
        ) {
          const relative = path.relative(sessionPath, value);
          candidates.add(scope + relative.split(path.sep).map(encodeURIComponent).join('/'));
        }
      } else if (Array.isArray(value)) {
        value.slice(0, 30).forEach(item => collect(item, depth + 1));
      } else if (value && typeof value === 'object') {
        Object.values(value as Record<string, unknown>)
          .slice(0, 30)
          .forEach(item => collect(item, depth + 1));
      }
    };
    collect(execution.result);
    collect(execution.metadata?.result);
    collect(execution.metadata?.latestFrame);
    const fullToolData = asRecord((execution as unknown as Record<string, unknown>).fullToolData);
    collect(fullToolData?.response);
    const isVideo = (uri: string) => /\.(?:mp4|mov|webm|m4v)(?:[?#]|$)/i.test(uri);
    const isImage = (uri: string) => /\.(?:png|jpe?g|webp|gif)(?:[?#]|$)/i.test(uri);
    const ordered = [...candidates].sort((a, b) => {
      const priority = (uri: string) =>
        requiresTimeVaryingVideoProof(todoContent)
          ? isVideo(uri)
            ? 0
            : isImage(uri)
              ? 1
              : 2
          : isImage(uri)
            ? 0
            : isVideo(uri)
              ? 1
              : 2;
      return priority(a) - priority(b);
    });
    for (const assetUri of ordered) {
      const resolved = await this.resolveProof(
        agentId,
        sessionId,
        assetUri,
        todoContent,
        todoCreatedAt,
        boundingBox,
        caption,
        undefined,
        undefined,
        execution
      );
      if (resolved.proof) return resolved;
    }
    if (requiresRenderedProductProof(todoContent)) {
      return {
        proof: null,
        error:
          'This visual todo needs an image or video from the referenced execution. Capture the finished product and attach it, or reference that proof-producing tool execution.',
      };
    }
    const result = auditedExecutionResult(execution);
    if (!meaningfulExecutionResult(result)) {
      return {
        proof: null,
        error: 'The referenced execution has no result to preview as evidence.',
      };
    }
    const name = `todo-${todoId.replace(/[^a-zA-Z0-9_-]/g, '-')}-${executionId.replace(/[^a-zA-Z0-9_-]/g, '-')}.png`;
    const relative = path.join('proofs', 'tool-executions', name);
    const imagePath = path.join(sessionPath, relative);
    if (
      !(await captureToolPreviewImage(
        { execution: { ...execution, result }, phase: 'response' },
        imagePath
      ))
    ) {
      return { proof: null, error: 'Could not render the referenced tool execution as proof.' };
    }
    return this.resolveProof(
      agentId,
      sessionId,
      scope + relative.split(path.sep).map(encodeURIComponent).join('/'),
      todoContent,
      todoCreatedAt,
      boundingBox,
      caption,
      undefined,
      undefined,
      execution
    );
  }

  private valueContainsAssetUri(value: unknown, assetUri: string, depth = 0): boolean {
    if (value === assetUri) return true;
    if (depth >= 8 || !value || typeof value !== 'object') return false;
    if (Array.isArray(value)) {
      return value.some(item => this.valueContainsAssetUri(item, assetUri, depth + 1));
    }
    return Object.values(value as Record<string, unknown>).some(item =>
      this.valueContainsAssetUri(item, assetUri, depth + 1)
    );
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

    const aglitAliasMatch = imageAssetUri.match(/^~\/\.aglit-ai\/sessions\/([^/]+)\/(.+)$/);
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
    const assetSessionPath =
      assetAgentId === 'sessions'
        ? path.join(PathManager.getUserDataPath(), 'sessions', sessionId)
        : sessionPath;
    const localPath = path.join(assetSessionPath, ...rest);
    return fs.existsSync(localPath) ? localPath : undefined;
  }

  private formatTodoItem(item: SessionTodoItem): Record<string, unknown> {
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
    if (item.completionSummary) {
      formatted.completionSummary = item.completionSummary;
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

    if (item.proof) {
      // Preserve stream linkage and crop/source metadata with the canonical proof record.
      formatted.proof = { ...item.proof };
    }

    return formatted;
  }
}
