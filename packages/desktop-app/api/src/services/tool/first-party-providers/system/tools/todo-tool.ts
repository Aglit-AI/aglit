import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import type {
  CallToolResult,
  P1TodoInput,
  TodoAddInput,
  TodoMarkDoneInput,
  TodoReopenInput,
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
import { TODO_COMPLETION_GUIDANCE } from '../../../../chat/todo-completion-guidance';
import { excerptTerminalProof } from '../../../../chat/todo-proof-excerpt';
import { createManualTodoProof, manualTodoActor } from '../../../../chat/todo-manual-completion';
import { FILE_RESULT_PROOF_GUIDANCE, TASK_COMPLETION_PROOF_HINT, TASK_FINAL_REPLY_GUIDANCE } from '../../../../chat/todo-completion-guidance';
import { PathManager } from '../../../../../utils/path-manager';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { normalizeProofBoundingBox } from '../../../proof-image-quality';
import { resolveProofMedia } from '../../../proof-media-service';
import { captureToolPreviewImageWithReason } from '../../../../agent/approval-notification-preview';
import { resolveAuditedToolPreviewResult } from '@aglit-ai/runtime-api/provider/conversation-history';

// All valid actions for p1_todo
type TodoAction = 'add' | 'mark_done' | 'reopen' | 'view';

type ProofResolutionResult =
  | { proof: SessionTodoProof; error?: undefined }
  | { proof: null; error?: string };

type TodoCompletionDetails = {
  employeeId: string;
  sessionId: string;
  todoId: string;
  todoContent: string;
  completionSummary: string;
  assetUri: string;
  mimeType?: string;
  thumbnailAssetUri?: string;
  imageUrl?: string;
  toolExecutionId?: string;
  toolName?: string;
};

type TodoCompletedNotifier = (
  details: Omit<TodoCompletionDetails, 'assetUri'> & { assetUri?: string }
) => Promise<void>;

type TodoCancelledNotifier = (details: {
  employeeId: string;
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
    const employeeId = context?.employeeId;
    const sessionId = context?.sessionId;

    if (!employeeId || !sessionId) {
      return this.createErrorResult('Missing employeeId or sessionId in context', {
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
        return this.addTodos(employeeId, sessionId, (args as TodoAddInput).items);
      case 'reopen': {
        const { todoId, reason } = args as TodoReopenInput;
        if (typeof todoId !== 'string' || !todoId.trim() || typeof reason !== 'string' || !reason.trim()) {
          return this.createErrorResult('A todo ID and reopen reason are required', { windowId: 'system' });
        }
        try {
          const item = await this.todoService.reopenTodo(employeeId, sessionId, todoId.trim(), reason);
          if (!item) return this.createErrorResult('Todo was not found in this session', { windowId: 'system' });
          await this.emitTodosUpdated(employeeId, sessionId);
          return this.createSuccessResult({
            action: 'reopen', success: true, todoId: item.id, content: item.content,
            status: 'pending', reopenReason: item.reopenReason,
          }, 'system', `Reopened todo: ${item.content}`);
        } catch (error) {
          return this.createErrorResult(error instanceof Error ? error.message : 'Unable to reopen todo', { windowId: 'system' });
        }
      }
      case 'mark_done':
        return this.markDone(
          employeeId,
          sessionId,
          args as TodoMarkDoneInput,
          context?.id,
          Date.now(),
          (context as (ToolExecutionContext & { [manualTodoActor]?: string }) | undefined)?.[manualTodoActor]
        );
      case 'view': {
        const viewArgs = args as TodoViewInput;
        return this.viewTodos(employeeId, sessionId, viewArgs.statusFilter);
      }
      default: {
        return assertNever(normalizedAction as never);
      }
    }
  }

  private async addTodos(
    employeeId: string,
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
        employeeId,
        sessionId,
        validItems
      );

      // The guidance is identical for every todo; state it once instead of per item.
      const addedList = `${addedItems
        .map((item, idx) => `${idx + 1}. ${item.content} (id: ${item.id})`)
        .join('\n')}\n\nFor each todo: ${TODO_COMPLETION_GUIDANCE}`;

      const summary = {
        total: allItems.length,
        pending: allItems.filter(i => i.status === 'pending').length,
        inProgress: allItems.filter(i => i.status === 'in_progress').length,
        completed: allItems.filter(i => i.status === 'completed').length,
        cancelled: allItems.filter(i => i.status === 'cancelled').length,
      };

      await this.emitTodosUpdated(employeeId, sessionId);

      return this.createSuccessResult(
        {
          addedCount: addedItems.length,
          addedItems: addedItems.map(i => ({
            id: i.id,
            content: i.content,
            completionGuidance: TODO_COMPLETION_GUIDANCE,
          })),
          summary,
        },
        'system',
        `Added ${addedItems.length} todo(s):\n${addedList}\n\nTotal todos: ${summary.total} (${summary.pending} pending, ${summary.inProgress} in progress, ${summary.completed} completed, ${summary.cancelled} cancelled)`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to add todos: ${errorMessage}`, {
        windowId: 'system',
      });
    }
  }

  private async markDone(
    employeeId: string,
    sessionId: string,
    args: TodoMarkDoneInput,
    completionExecutionId: string | undefined,
    completionStartedAt: number,
    manualActorEmail?: string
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
      return this.createErrorResult('todoId is required', {
        windowId: 'system',
      });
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
    const manualCompletion = args.manualCompletion === true;
    if (
      manualCompletion &&
      (!manualActorEmail || hasCancellation || cancelledReason !== undefined ||
        explicitProofInput !== undefined || completionSummary !== undefined)
    ) {
      return this.createErrorResult('Manual todo completion requires an authenticated user action in the app.', {
        windowId: 'system',
      });
    }
    const trimmedCompletionSummary = manualCompletion
      ? `${manualActorEmail} marked this todo complete`
      : completionSummary?.trim();

    if (proofToolExecutionId && proofToolExecutionId === completionExecutionId) {
      return this.createErrorResult(
        'Cannot use this todo completion execution as proof. Use an earlier successful source tool execution ID or an inspected image.',
        { windowId: 'system' }
      );
    }
    if (explicitProof?.assetUri && explicitProof?.imageAssetUri) {
      return this.createErrorResult('Supply only one proof asset URI.', { windowId: 'system' });
    }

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
        `/session-assets/${encodeURIComponent(employeeId)}/${encodeURIComponent(sessionId)}/`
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

    // Proof is optional. When none is supplied, the most recent successful source
    // tool result since this todo was created is attached automatically (see
    // resolveAutomaticProof). Completion is never blocked on publishing proof.
    const automaticProof = !hasCancellation && !hasMediaProof && !manualCompletion;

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
      const existingTodo = await this.todoService.getItem(employeeId, sessionId, todoId);
      if (!existingTodo) {
        return this.createErrorResult(`Todo with id '${todoId}' not found`, {
          windowId: 'system',
        });
      }

      if (existingTodo.status === 'completed' || existingTodo.status === 'cancelled') {
        return this.createErrorResult(
          `Todo '${todoId}' is already ${existingTodo.status}. Cannot update resolved todos.`,
          { windowId: 'system' }
        );
      }

      let isLastOpenTodo = false;
      // The last todo needs proof a person can check during review.
      // Automatic proof and bare tool execution IDs are insufficient for this step.
      if (!hasCancellation && !manualCompletion && (!existingTodo.type || existingTodo.type === 'todo')) {
        const openOthers = (await this.todoService.list(employeeId, sessionId)).filter(item =>
          item.id !== existingTodo.id && (!item.type || item.type === 'todo') &&
          item.status !== 'completed' && item.status !== 'cancelled');
        isLastOpenTodo = openOthers.length === 0;
        if (isLastOpenTodo && !proofReference) {
          return this.createErrorResult(TASK_COMPLETION_PROOF_HINT, { windowId: 'system' });
        }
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
          employeeId,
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

        await this.emitTodosUpdated(employeeId, sessionId);
        void this.notifyCancelledTodo(
          employeeId,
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
      const proof: ProofResolutionResult = manualCompletion && manualActorEmail
        ? { proof: await createManualTodoProof(employeeId, sessionId, manualActorEmail) }
        : proofToolExecutionId
        ? await this.resolveExecutionProof(
            employeeId,
            sessionId,
            todoId,
            proofToolExecutionId,
            existingTodo.content,
            new Date(existingTodo.createdAt).getTime(),
            proofBoundingBox,
            proofCaption,
            completionStartedAt
          )
        : hasMediaProof
          ? await this.resolveProof(
              employeeId,
              sessionId,
              proofReference!,
              existingTodo.content,
              new Date(existingTodo.createdAt).getTime(),
              proofBoundingBox,
              proofCaption,
              proofMimeType,
              proofThumbnailAssetUri
            )
          : automaticProof
            ? await this.resolveAutomaticProof(
                employeeId,
                sessionId,
                todoId,
                existingTodo.content,
                new Date(existingTodo.createdAt).getTime(),
                completionExecutionId,
                completionStartedAt
              )
            : { proof: null, error: undefined };

      if (hasMediaProof && !proof.proof) {
        return this.createErrorResult(
          proof.error || 'Could not validate the session-scoped proof media.',
          { windowId: 'system' }
        );
      }

      const proofImagePath =
        proof.proof?.thumbnailAssetUri ||
        proof.proof?.framePath ||
        (proof.proof?.mimeType?.startsWith('image/') ? proof.proof?.assetUri : undefined);

      if (!proofImagePath) {
        // A bare execution ID would fail the final-item check on the next call.
        if (isLastOpenTodo) {
          return this.createErrorResult(
            'This attachment has no review preview. Use an inspected image or recording for visible behavior. ' +
              FILE_RESULT_PROOF_GUIDANCE + ' A tool execution ID alone cannot complete the last todo.',
            { windowId: 'system' }
          );
        }
        // Proof is mandatory but never published by hand: it is taken from the
        // check the agent already ran. Only a todo with no check behind it fails.
        return this.createErrorResult(
          automaticProof
            ? 'No proof to attach: no successful check ran since this todo was created. Run the real check now (a screenshot of the changed UI, or the reproducer/regression command), then call mark_done again; its result is attached automatically.'
            : 'Completion requires a notification image. Attach an inspected image/file or reference a successful source proof.toolExecutionId so its actual result preview can be rendered.',
          { windowId: 'system' }
        );
      }
      // Validate ownership, freshness and proof provenance above, then persist.
      // Manager review observes completed todos; it must not gate each mark_done
      // behind a separate hidden model invocation.
      const updatedItem = await this.todoService.markTodoDone(
        employeeId,
        sessionId,
        todoId,
        proof.proof ?? undefined,
        trimmedCompletionSummary!,
        notes
      );

      if (!updatedItem) {
        return this.createErrorResult(`Failed to update todo '${todoId}'`);
      }

      await this.emitTodosUpdated(employeeId, sessionId);

      const proofSummary = proof.proof?.description || trimmedCompletionSummary!;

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
          employeeId,
          sessionId,
          content: `✅ ${updatedItem.content}\n${trimmedCompletionSummary!}`,
          source: 'todo_completed',
          metadata: {
            todoId: updatedItem.id,
            todoContent: updatedItem.content,
            completionSummary: trimmedCompletionSummary!,
            ...(proof.proof ? { completedTodoProofItems: [completedTodoProofItem] } : {}),
          },
          proof: proof.proof?.assetUri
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
          employeeId,
          sessionId,
          updatedItem.id,
          'Completion timeline delivery failed before notification.',
          updatedItem.completedAt
        );
        await this.emitTodosUpdated(employeeId, sessionId);
        throw timelineError;
      }

      // The completion is saved and on the timeline. Notification delivery waits on
      // the account relay (up to 15 s when it is unreachable) and its failure was
      // already only logged, so it must not hold the caller's response.
      void Promise.resolve()
        .then(() => this.notifyTodoCompleted?.({
          employeeId,
          sessionId,
          todoId: updatedItem.id,
          todoContent: updatedItem.content,
          completionSummary: trimmedCompletionSummary!,
          toolExecutionId: proofToolExecutionId,
          toolName: proofToolExecutionId ? proof.proof?.toolName : undefined,
          assetUri: proof.proof?.assetUri,
          mimeType: proof.proof?.mimeType,
          thumbnailAssetUri: proof.proof?.thumbnailAssetUri,
          // Native image attachments need the original inspected artifact; the
          // completion card may retain its cropped thumbnail independently.
          imageUrl: proof.proof?.mimeType?.startsWith('image/')
            ? proof.proof.assetUri || proofImagePath
            : proofImagePath,
        }))
        .catch(notificationError => {
          console.warn(
            '[TodoTool] Completion persisted and timeline delivered, but notification delivery failed:',
            notificationError
          );
        });

      const persistedStatus = updatedItem.status;
      const persistedProof = updatedItem.proof;
      const remainingTodos = await this.todoService.getSummary(employeeId, sessionId).catch(() => null);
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
          status: persistedStatus,
        },
        'system',
        [
          persistedStatus === 'completed'
            ? `Marked todo as completed: "${updatedItem.content}"`
            : `Todo remains ${persistedStatus}: "${updatedItem.content}"`,
          persistedProof
            ? `Proof${automaticProof ? ' (attached automatically)' : ''}: ${persistedProof.description || proofSummary}\nAsset: ${persistedProof.assetUri}`
            : automaticProof
              ? 'Proof attached automatically.'
              : undefined,
          persistedStatus === 'completed' && remainingTodos?.allResolved && !manualCompletion
            ? `All saved todos are resolved. ${TASK_FINAL_REPLY_GUIDANCE}`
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

  private async notifyCancelledTodo(
    employeeId: string,
    sessionId: string,
    todoId: string,
    todoContent: string,
    cancelledReason: string,
    cancelledType?: string
  ): Promise<void> {
    if (!this.notifyTodoCancelled) {
      return;
    }

    // The cancellation is already saved; do not hold the response on relay delivery.
    void Promise.resolve()
      .then(() => this.notifyTodoCancelled!({
        employeeId,
        sessionId,
        todoId,
        todoContent,
        cancelledReason,
        cancelledType,
      }))
      .catch(error => {
        console.warn('[TodoTool] Failed to send todo cancellation notification:', error);
      });
  }

  private getNotificationImageUrl(
    framePath?: string,
    employeeId?: string,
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
      if (!employeeId || !sessionId) return undefined;
      const localImagePath = this.resolveSessionImageAssetPath(trimmed, employeeId, sessionId);
      return localImagePath
        ? this.getNotificationImageUrl(localImagePath, employeeId, sessionId)
        : undefined;
    }

    if (path.isAbsolute(trimmed) && fs.existsSync(trimmed) && employeeId && sessionId) {
      const sessionPath = this.todoService.getSessionPath(employeeId, sessionId);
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
          path.resolve(sessionPath) === path.resolve(globalSessionPath) ? 'sessions' : employeeId;
        return `/session-assets/${encodeURIComponent(scope)}/${encodeURIComponent(sessionId)}/${relativeToSession
          .split(path.sep)
          .map(segment => encodeURIComponent(segment))
          .join('/')}`;
      }
      const extension = path.extname(trimmed) || '.png';
      const filename = `todo-proof-${Date.now()}${extension}`;
      const relativeSegments = ['assets', 'notifications', filename];
      const destination = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId, ...relativeSegments);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(trimmed, destination);
      return `/session-assets/${encodeURIComponent(employeeId)}/${encodeURIComponent(sessionId)}/${relativeSegments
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

  private async emitTodosUpdated(employeeId: string, sessionId: string): Promise<void> {
    try {
      const items = await this.todoService.list(employeeId, sessionId);
      const summary = await this.todoService.getSummary(employeeId, sessionId);
      const chatOrchestratorModule =
        (await import('../../../../chat/chat-orchestrator-service')) as unknown as {
          emitEventToSession?: (targetSessionId: string, event: Record<string, unknown>, ownerEmployeeId: string) => boolean;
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
      }, employeeId);
    } catch (error) {
      console.warn('⚠️ [TodoTool] Failed to emit todos_updated event:', error);
    }
  }

  private async viewTodos(
    employeeId: string,
    sessionId: string,
    statusFilter?: string
  ): Promise<CallToolResult> {
    try {
      let items = await this.todoService.list(employeeId, sessionId);
      const summary = await this.todoService.getSummary(employeeId, sessionId);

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
                    line += `\n   ${item.proof.description || 'Completed manually by user'}`;
                    if (item.proof.assetUri) line += `\n   Completion image: ${item.proof.assetUri}`;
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

      // Guidance once per view, not once per open todo (it is ~1 KB each).
      const openCount = items.filter(item => item.status !== 'completed' && item.status !== 'cancelled').length;
      const summaryText = `\nSummary: ${summary.total} total | ${summary.pending} pending | ${summary.inProgress} in progress | ${summary.completed} completed | ${summary.cancelled} cancelled` +
        (openCount > 0 ? `\n\nFor each open todo: ${TODO_COMPLETION_GUIDANCE}` : '');

      const viewResult = {
        items: formattedItems,
        summary,
      };
      const result = this.createSuccessResult(
        viewResult,
        'system',
        `Todo List:\n${todoListText}${summaryText}`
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
    employeeId: string,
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
          employeeId,
          sessionId,
          agentSessionPath: this.todoService.getSessionPath(employeeId, sessionId),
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
            ? await this.todoService.list(employeeId, sessionId)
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
            ? this.chatHistoryService.getConversationById(sessionId, employeeId, {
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
                execution.toolName === 'p1_browser_use' ||
                execution.toolName === 'p1_computer_use' ||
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
          this.todoService.getSessionPath(employeeId, sessionId),
          relative
        );
        await fs.promises.mkdir(path.dirname(destination), { recursive: true });
        await fs.promises.writeFile(destination, bytes);
        assetUri = `/session-assets/${encodeURIComponent(employeeId)}/${encodeURIComponent(sessionId)}/${relative.split(path.sep).map(encodeURIComponent).join('/')}`;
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

  /**
   * Pick proof for a completion that supplied none: the newest successful source
   * tool execution in this session after the todo was created. Captures from
   * browser/desktop/device tools win over other tools, so a passing UI check is
   * attached as its screenshot. Finding none fails mark_done with an instruction
   * to run the check; the agent never has to publish proof by hand.
   */
  private async resolveAutomaticProof(
    employeeId: string,
    sessionId: string,
    todoId: string,
    todoContent: string,
    todoCreatedAt: number,
    completionExecutionId: string | undefined,
    completionStartedAt: number
  ): Promise<ProofResolutionResult> {
    if (typeof this.chatHistoryService.getConversationById !== 'function') return { proof: null };
    const captureTools = new Set([
      'p1_browser', 'p1_browser_use', 'p1_desktop', 'p1_computer_use', 'p1_iphone',
      'p1_livestream', 'view_image',
    ]);
    type Candidate = { id: string; capture: boolean; terminal: boolean; diff: boolean; timestamp: number };
    const candidates: Candidate[] = [];
    try {
      let offset = 0;
      // Newest pages first; stop once a page is entirely older than the todo.
      for (let pageCount = 0; pageCount < 3; pageCount++) {
        const page = await this.chatHistoryService.getConversationById(sessionId, employeeId, {
          includeMessages: false,
          includeToolExecutions: true,
          includeFullToolData: false,
          toolExecutionLimit: 40,
          toolExecutionOffset: offset,
        });
        if (!page || page.employeeId !== employeeId) break;
        let newerThanTodo = false;
        for (const execution of page.toolExecutions ?? []) {
          const timestamp = new Date(execution.timestamp).getTime();
          if (!Number.isFinite(timestamp) || timestamp <= todoCreatedAt) continue;
          newerThanTodo = true;
          if (
            execution.id === completionExecutionId ||
            timestamp > completionStartedAt ||
            execution.isError ||
            execution.approvalStatus === 'rejected' ||
            (execution.toolExecutionContext?.status &&
              execution.toolExecutionContext.status !== 'completed') ||
            execution.metadata?.isExecuting === true ||
            asRecord(execution.arguments)?.sensitive_text === true ||
            execution.toolName === 'p1_todo' ||
            execution.toolName === 'p1_task' ||
            execution.toolName === 'p1_system'
          ) continue;
          candidates.push({
            id: execution.id,
            capture: captureTools.has(execution.toolName),
            terminal: execution.toolName === 'p1_terminal',
            diff: execution.toolName === 'p1_file' &&
              ['patch', 'update'].includes(String(asRecord(execution.arguments)?.action)),
            timestamp,
          });
        }
        const next = page.sessionContext?.nextToolExecutionOffset;
        if (!newerThanTodo || !page.sessionContext?.hasOlderToolExecutions ||
            typeof next !== 'number' || next <= offset) break;
        offset = next;
      }
    } catch (error) {
      console.warn('[TodoTool] Automatic proof lookup failed:', error);
      return { proof: null };
    }
    candidates.sort((left, right) =>
      Number(right.capture) - Number(left.capture) || right.timestamp - left.timestamp);
    // Prefer original visual evidence before rendering any source transcript.
    for (const allowRenderedFallback of [false, true]) {
      const ordered = allowRenderedFallback
        ? [...candidates].sort((left, right) =>
            Number(right.diff) - Number(left.diff) ||
            Number(left.terminal) - Number(right.terminal) ||
            right.timestamp - left.timestamp)
        : candidates;
      for (const candidate of ordered) {
        if (!allowRenderedFallback && candidate.terminal) continue;
        try {
          const resolved = await this.resolveExecutionProof(
            employeeId, sessionId, todoId, candidate.id, todoContent, todoCreatedAt,
            undefined, undefined, completionStartedAt, allowRenderedFallback
          );
          if (resolved.proof) return resolved;
        } catch (error) {
          console.warn('[TodoTool] Automatic proof candidate failed:', error);
        }
      }
    }
    return { proof: null };
  }

  private async resolveExecutionProof(
    employeeId: string,
    sessionId: string,
    todoId: string,
    executionId: string,
    todoContent: string,
    todoCreatedAt: number,
    boundingBox?: { x: number; y: number; width: number; height: number },
    caption?: string,
    completionStartedAt = Date.now(),
    allowRenderedFallback = true
  ): Promise<ProofResolutionResult> {
    const execution = await this.chatHistoryService.getSessionExecutionById(sessionId, employeeId, executionId);
    if (
      !execution ||
      execution.isError ||
      execution.approvalStatus === 'rejected' ||
      (execution.toolExecutionContext?.status &&
        execution.toolExecutionContext.status !== 'completed') ||
      execution.metadata?.isExecuting === true
    ) {
      return {
        proof: null,
        error: 'proof.toolExecutionId must name a successful completed tool in this session.',
      };
    }
    const executionTimestamp = new Date(execution.timestamp).getTime();
    if (!Number.isFinite(executionTimestamp) || executionTimestamp > completionStartedAt) {
      return {
        proof: null,
        error: 'Source tool execution must be earlier than this todo completion call.',
      };
    }
    if (executionTimestamp <= todoCreatedAt) {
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
      (execution.toolName === 'p1_task' &&
        (action === 'complete' ||
          (action === 'update' && asRecord(execution.arguments)?.status === 'completed')))
    ) {
      return {
        proof: null,
        error: 'Completion receipts and task status are not source evidence.',
      };
    }

    const sessionPath = this.todoService.getSessionPath(employeeId, sessionId);
    const scope = `/session-assets/${encodeURIComponent(employeeId)}/${encodeURIComponent(sessionId)}/`;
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
    const isImage = (uri: string) => /\.(?:png|jpe?g|webp|gif)(?:[?#]|$)/i.test(uri);
    const ordered = [...candidates].sort((a, b) => Number(isImage(b)) - Number(isImage(a)));
    // Terminal snapshots are images of transcripts. Render a bounded excerpt instead.
    for (const assetUri of execution.toolName === 'p1_terminal' ? [] : ordered) {
      if (/\/(?:terminals?\/|(?:proofs\/)?terminal[-_])/i.test(assetUri)) continue;
      const resolved = await this.resolveProof(
        employeeId,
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
      if (
        resolved.proof &&
        (resolved.proof.mimeType?.startsWith('image/') ||
          resolved.proof.mimeType?.startsWith('video/') ||
          resolved.proof.thumbnailAssetUri ||
          resolved.proof.framePath)
      )
        return resolved;
    }
    if (!allowRenderedFallback) return { proof: null };
    const result = resolveAuditedToolPreviewResult(execution);
    if (result === undefined) {
      return {
        proof: null,
        error: 'The referenced execution has no result to preview as evidence.',
      };
    }
    // Mobile attachments need concrete image bytes, even for text tool results.
    // Render the audited result rather than manufacturing a completion receipt.
    const name = `todo-${todoId.replace(/[^a-zA-Z0-9_-]/g, '-')}-${executionId.replace(/[^a-zA-Z0-9_-]/g, '-')}.png`;
    const relative = path.join('proofs', 'tool-executions', name);
    const imagePath = path.join(sessionPath, relative);
    const captureFailure = await captureToolPreviewImageWithReason(
      { execution: { ...execution, result: execution.toolName === 'p1_terminal' ? excerptTerminalProof(result, todoContent) : result }, phase: 'response' },
      imagePath
    );
    if (captureFailure !== null) {
      return {
        proof: null,
        error: `Could not render the source tool result as a notification image: ${captureFailure}`,
      };
    }
    return this.resolveProof(
      employeeId,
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
    employeeId: string,
    sessionId: string
  ): string | undefined {
    const sessionPath = this.todoService.getSessionPath(employeeId, sessionId);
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
    const [, rawEmployeeId, rawSessionId, rawRest] = match;
    const assetEmployeeId = decodeURIComponent(rawEmployeeId);
    const assetSessionId = decodeURIComponent(rawSessionId);
    if ((assetEmployeeId !== employeeId && assetEmployeeId !== 'sessions') || assetSessionId !== sessionId) {
      return undefined;
    }
    const rest = rawRest
      .split('/')
      .map(segment => decodeURIComponent(segment))
      .filter(Boolean);
    const assetSessionPath =
      assetEmployeeId === 'sessions'
        ? path.join(PathManager.getUserDataPath(), 'sessions', sessionId)
        : sessionPath;
    const localPath = path.join(assetSessionPath, ...rest);
    return fs.existsSync(localPath) ? localPath : undefined;
  }

  private formatTodoItem(item: SessionTodoItem): Record<string, unknown> {
    const formatted: Record<string, unknown> = {
      id: item.id,
      content: item.content,
      completionGuidance: TODO_COMPLETION_GUIDANCE,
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
