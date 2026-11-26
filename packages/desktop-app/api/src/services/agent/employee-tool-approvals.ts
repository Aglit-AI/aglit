import { container } from 'tsyringe';
import { CallToolResult } from '@aglit-ai/types';
import { emitEventToSession } from '../chat/chat-orchestrator-service';
import { TaskService } from '../task/task-service';
import { requireBiometricToolApproval } from '../tool/first-party-providers/system/tools/biometric-approval';
import { PausedToolService, PendingApprovalEntry } from '../../runtime/desktop-approvals';
import { classifyApprovalIntent, type ApprovalIntentClassification } from '../voice/approval-intent-classifier';
import { buildApprovalRejectionFollowUpResult } from './tool-rejection-followup';
import type { EmployeeToolExecution } from './employee-tool-execution';
import type { EmployeeToolHistory } from './employee-tool-history';
import { SystemSettingsServiceLike, verboseLog, isRecord } from './employee-tool-support';
import { isSavedCredentialApproval, SAVED_CREDENTIAL_APPROVAL_REFUSAL } from './saved-credential-approval';

const DEBUG_REJECTION_REASON = process.env.AGLIT_DEBUG_REJECTION_REASON === '1';

interface EmployeeToolApprovalsPorts {
  logApprovedToolExecutionStart: EmployeeToolHistory['logApprovedToolExecutionStart'];
  logToolRejection: EmployeeToolHistory['logToolRejection'];
  systemSettingsService: SystemSettingsServiceLike | undefined;
  throwIfSessionStopped: EmployeeToolExecution['throwIfSessionStopped'];
  toolApprovalService: PausedToolService;
}

/** Resolves existing paused approvals without creating another execution loop. */
export class EmployeeToolApprovals {

  constructor(private readonly ports: EmployeeToolApprovalsPorts) {}


  getToolApprovalService(): PausedToolService | null {
    if (this.ports.toolApprovalService) {
      return this.ports.toolApprovalService;
    }

    try {
      const resolved = container.resolve(PausedToolService);
      if (resolved) {
        this.ports.toolApprovalService = resolved;
        return resolved;
      }
    } catch {
      // Fall through to the string token used by the bootstrap path.
    }

    try {
      const resolved = container.resolve<PausedToolService>('PausedToolService');
      if (resolved) {
        this.ports.toolApprovalService = resolved;
        return resolved;
      }
    } catch {
      // The caller can continue without approval-resolution behavior.
    }

    return null;
  }


  async approvePendingTool(
    employeeId: string,
    toolExecutionId: string,
    manualActionId?: string,
    decisionOptions?: {
      decisionActor?: import('../../runtime/desktop-approvals').ApprovalDecisionActor;
      validate: (entry: import('../../runtime/desktop-approvals').PendingApprovalEntry) => void;
      beforeDecision: (
        entry: import('../../runtime/desktop-approvals').PendingApprovalEntry
      ) => Promise<void>;
    },
    decisionGuard?: () => Promise<void>,
    userInputAnswers?: import('@aglit-ai/types').NativeUserInputAnswers,
    userInputAuthor?: import('@aglit-ai/types/generated/runtime-api-types').MessageAuthor
  ): Promise<CallToolResult> {
    const approvals = this.getToolApprovalService();
    if (!approvals) throw new Error('Tool approval service is unavailable');
    await approvals.ensureStorageLoaded();
    if (decisionGuard) await decisionGuard();
    const pending = approvals.getPendingApproval(toolExecutionId);
    if (!pending || pending.employeeId !== employeeId) throw new Error('Original pending approval is unavailable');
    if (decisionOptions) {
      await decisionOptions.beforeDecision(pending);
      if (approvals.getPendingApproval(toolExecutionId) !== pending) throw new Error('Approval changed');
      decisionOptions.validate(pending);
    }
    if (pending.userInputRequest && manualActionId) throw new Error('Answer the original native questions');
    if (pending.pausedType !== 'manual' && !approvals.hasExecutionOwner(toolExecutionId)) {
      throw new Error('The original tool call is no longer waiting; start a new request.');
    }
    if (pending.sessionId) this.ports.throwIfSessionStopped(pending.sessionId, 'Tool request was stopped');
    const entry = approvals.consumePendingApproval(toolExecutionId, {
      status: 'approved', resolvedAt: new Date().toISOString(),
      ...(decisionOptions?.decisionActor ? { decisionActor: decisionOptions.decisionActor } : {}),
      ...(manualActionId ? { chosenActionId: manualActionId } : {}),
      ...(userInputAnswers ? { userInputAnswers } : {}),
      ...(pending.userInputRequest && userInputAuthor ? { userInputAuthor } : {}),
    });
    if (!entry) throw new Error('Approval already resolved');
    return { content: [{ type: 'text', text: 'Decision delivered to the original tool call.' }], isError: false };
  }


  reactivateChatTaskAfterApproval(sessionId: string): void {
    try {
      void container
        .resolve(TaskService)
        .applyChatSessionTaskLifecycleEvent(
          sessionId,
          'user_message',
          'Tool approval resolved; task execution is continuing.'
        )
        .catch(error => {
          console.warn('[EmployeeManagementService] Failed to reactivate approved task:', error);
        });
    } catch (error) {
      // Some lightweight execution/test containers do not register task storage. Approval and
      // provider resumption must remain available even when no linked Tasks surface exists.
      console.warn(
        '[EmployeeManagementService] Task lifecycle service unavailable after approval:',
        error
      );
    }
  }


  /**
   * Handle tool rejection when the pending approval entry is not found (e.g., after app restart).
   * This records the rejection and resolves the original waiting tool call.
   */
  async rejectPendingTool(
    employeeId: string,
    toolExecutionId: string,
    reason?: string,
    options?: {
      hideReasonFromConversation?: boolean;
      rejectionSource?: PendingApprovalEntry['rejectionSource'];
      decisionGuard?: () => Promise<void>;
      decisionActor?: import('../../runtime/desktop-approvals').ApprovalDecisionActor;
      validate?: (entry: import('../../runtime/desktop-approvals').PendingApprovalEntry) => void;
      beforeDecision?: (
        entry: import('../../runtime/desktop-approvals').PendingApprovalEntry
      ) => Promise<void>;
    }
  ): Promise<void> {
    const toolApprovalService = this.getToolApprovalService();
    if (!toolApprovalService) {
      throw new Error('Tool approval service is unavailable');
    }
    await toolApprovalService.ensureStorageLoaded();

    const hideReasonFromConversation = options?.hideReasonFromConversation === true;
    if (options?.decisionActor) {
      const pending = toolApprovalService.getPendingApproval(toolExecutionId);
      if (!pending || pending.employeeId !== employeeId || !options.validate || !options.beforeDecision)
        throw new Error('The exact pending approval is unavailable.');
      await options.beforeDecision(pending);
      const current = toolApprovalService.getPendingApproval(toolExecutionId);
      if (!current) throw new Error('The exact pending approval was already resolved.');
      options.validate(current);
    }
    const rejectedAt = new Date().toISOString();
    const rejectionReason = reason?.trim();
    if (options?.decisionGuard) await options.decisionGuard();
    const authoritativeEntry = toolApprovalService.getPendingApproval(toolExecutionId);
    if (authoritativeEntry && authoritativeEntry.employeeId !== employeeId) {
      throw new Error('Pending approval agent mismatch');
    }
    const entry = toolApprovalService.consumePendingApproval(toolExecutionId, {
      status: 'rejected',
      resolvedAt: rejectedAt,
      message: reason,
      ...(options?.rejectionSource ? { rejectionSource: options.rejectionSource } : {}),
      ...(hideReasonFromConversation ? { rejectionSource: { kind: 'system' as const } } : {}),
      ...(options?.decisionActor ? { decisionActor: options.decisionActor } : {}),
    });

    if (!entry || entry.employeeId !== employeeId) throw new Error('Original pending approval is unavailable');

    const { arguments: toolArgs, sessionId, sessionPath, requestedAt } = entry;
    const resolvedToolId = entry.presentation.resolvedToolId || entry.toolName;

    if (sessionPath) {
      await this.ports.logToolRejection(
        employeeId,
        resolvedToolId,
        toolArgs,
        {
          toolExecutionId,
          rejectedAt,
          requestedAt,
          reason,
          rejectionSource: entry.rejectionSource,
          hideReasonFromConversation,
          displayName: entry.presentation.displayName,
          resolvedToolId,
        },
        sessionPath
      );
    }

    const rejectionResult = buildApprovalRejectionFollowUpResult(rejectionReason, entry.rejectionSource);
    const rejectionEvent = {
      type: 'tool_error',
      data: {
        id: toolExecutionId,
        toolName: resolvedToolId,
        displayName: entry.presentation.displayName || resolvedToolId,
        arguments: toolArgs,
        result: rejectionResult,
        isError: true,
        error: rejectionReason,
        timestamp: new Date().toISOString(),
        metadata: {
          provider: 'mcp',
          employeeId,
          sessionId: sessionId ?? null,
          source: 'automation',
          isExecuting: false,
          resolvedToolId,
          ...(isRecord(entry.previewPayload)
            ? { previewPayload: entry.previewPayload }
            : isRecord(entry.preview)
              ? { previewPayload: entry.preview }
              : {}),
          requiresApprovalConfigured: true,
          requiresApproval: true,
          approvalStatus: 'rejected',
        },
      },
    };

    verboseLog('🛑 [EmployeeManagementService] Paused action rejected:', {
      toolExecutionId,
      employeeId,
      sessionId,
      toolName: resolvedToolId,
      reason: reason || 'User rejected the request.',
    });

    if (sessionId) {
      emitEventToSession(sessionId, rejectionEvent, employeeId);
    }
  }


  public async rejectPendingApprovalsForSession(
    sessionId: string,
    reason: string = 'Session ended before the tool could run.'
  ): Promise<void> {
    if (!sessionId) {
      return;
    }
    const toolApprovalService = this.getToolApprovalService();
    if (!toolApprovalService) {
      console.warn(
        '⚠️ [EmployeeManagementService] Tool approval service unavailable; cannot reject pending approvals.',
        { sessionId }
      );
      return;
    }
    const pendingApprovals = toolApprovalService.listPendingApprovalsForSession(sessionId);
    if (pendingApprovals.length === 0) {
      return;
    }

    for (const entry of pendingApprovals) {
      try {
        await this.rejectPendingTool(entry.employeeId, entry.id, reason, {
          hideReasonFromConversation: true,
        });
      } catch (error) {
        console.warn(
          '⚠️ [EmployeeManagementService] Failed to reject pending approval for stopped session:',
          {
            sessionId,
            id: entry.id,
            error,
          }
        );
      }
    }
  }


  public async resolvePendingApprovalFromUserMessage(options: {
    sessionId: string;
    message: string;
    expectedUserInput?: { toolExecutionId: string; employeeId: string };
    language?: string;
    unknownIntentBehavior?: 'reject' | 'ignore';
    explicitIntentOnly?: boolean;
    skipBiometricApproval?: boolean;
  }): Promise<{
    handled: boolean;
    success: boolean;
    action?: 'approve' | 'reject' | 'reply';
    toolExecutionId?: string;
    reason?: string;
    intentSource?: ApprovalIntentClassification['source'];
    error?: string;
    result?: CallToolResult;
  }> {
    const sessionId = options.sessionId?.trim();
    if (!sessionId) {
      return { handled: false, success: false, error: 'Missing sessionId' };
    }

    const toolApprovalService = this.getToolApprovalService();
    if (!toolApprovalService) {
      console.warn(
        '⚠️ [EmployeeManagementService] Tool approval service unavailable; skipping text approval resolution.',
        { sessionId }
      );
      return { handled: false, success: false };
    }

    let pendingApprovals = toolApprovalService.listPendingApprovalsForSession(sessionId);
    if (pendingApprovals.length === 0) {
      pendingApprovals = await toolApprovalService.rehydratePendingApprovalsForSession(sessionId);
    }
    if (options.expectedUserInput) {
      const expected = options.expectedUserInput;
      pendingApprovals = pendingApprovals.filter(entry => entry.id === expected.toolExecutionId &&
        entry.employeeId === expected.employeeId && entry.sessionId === sessionId && entry.userInputRequest);
      if (pendingApprovals.length !== 1) {
        return { handled: true, success: false, action: 'reply',
          error: 'The original question is no longer waiting. Open the conversation.' };
      }
    }
    if (pendingApprovals.length === 0) {
      return { handled: false, success: false };
    }

    const message = (options.message || '').trim();
    const unknownIntentBehavior = options.unknownIntentBehavior ?? 'reject';
    // A typed decision answers the request shown in the chat: the oldest pending one.
    const latest = [...pendingApprovals]
      .sort((left, right) => Date.parse(left.requestedAt) - Date.parse(right.requestedAt))[0];
    const fallbackToolName = latest.presentation.resolvedToolId || latest.toolName;
    const fallbackSessionId = latest.sessionId || sessionId;

    if (latest.userInputRequest) {
      if (!message || latest.userInputRequest.questions.length !== 1 ||
          latest.userInputRequest.questions.some(question => question.isSecret === true) ||
          /^(?:approve(?:d| all)?|allow|deny|reject)[.!\s]*$/i.test(message) ||
          !toolApprovalService.hasExecutionOwner(latest.id)) {
        return { handled: true, success: false, action: 'reply', toolExecutionId: latest.id,
          error: 'Answer the questions in the original chat.' };
      }
      const question = latest.userInputRequest.questions[0];
      toolApprovalService.consumePendingApproval(latest.id, {
        status: 'approved', userInputAnswers: { [question.id]: { answers: [message] } },
      });
      this.reactivateChatTaskAfterApproval(fallbackSessionId);
      return { handled: true, success: true, action: 'reply', toolExecutionId: latest.id };
    }

    const waitingSystemAction =
      latest.pausedType === 'manual' &&
      latest.toolName === 'p1_system' &&
      (latest.arguments?.action === 'request_clarification' ||
        latest.arguments?.action === 'respond_to_user');
    if (waitingSystemAction && message) {
      const hasExecutionOwner = toolApprovalService.hasExecutionOwner(latest.id);
      const resolvedEntry = toolApprovalService.consumePendingApproval(latest.id, {
        status: 'approved',
        resolvedAt: new Date().toISOString(),
        message,
        chosenActionId: 'reply',
      });
      if (!resolvedEntry) {
        return {
          handled: false,
          success: false,
          action: 'reply',
          toolExecutionId: latest.id,
          error: 'Waiting interaction disappeared before the reply was delivered.',
        };
      }
      await this.ports.logApprovedToolExecutionStart(latest.employeeId, resolvedEntry);
      this.reactivateChatTaskAfterApproval(fallbackSessionId);
      return {
        // A live execution owner receives the reply directly as its unresolved tool result.
        // After a process restart there is no waiter, so allow the normal provider route below
        // to resume the same native session with this user message instead.
        handled: hasExecutionOwner,
        success: true,
        action: 'reply',
        toolExecutionId: latest.id,
        reason: message,
        result: {
          content: [{ type: 'text', text: 'User reply delivered to waiting interaction.' }],
          isError: false,
          _meta: { x_aglit_user_msg: message },
        },
      };
    }

    const normalizedDirectIntent = message
      .toLowerCase()
      .replace(/[.!?\s]+$/g, '')
      .trim();
    if (normalizedDirectIntent === 'approve' || normalizedDirectIntent === 'approved') {
      // A chat message can be posted by an agent. Saved-password entry is approved
      // on its approval card, by a person.
      if (isSavedCredentialApproval(latest))
        return { handled: true, success: false, action: 'approve', toolExecutionId: latest.id,
          intentSource: 'regex', error: SAVED_CREDENTIAL_APPROVAL_REFUSAL };
      if (options.skipBiometricApproval !== true) {
        const biometricSettingsService =
          this.ports.systemSettingsService ??
          (() => {
            try {
              return container.resolve('SystemSettingsService') as SystemSettingsServiceLike;
            } catch {
              return undefined;
            }
          })();
        const approvalLabel =
          (typeof latest.presentation.displayName === 'string' &&
          latest.presentation.displayName.trim().length > 0
            ? latest.presentation.displayName.trim()
            : fallbackToolName) || 'tool execution';
        const approvalSessionKey = fallbackSessionId || `${latest.employeeId}:${latest.id}`;
        const authResult = await requireBiometricToolApproval({
          cacheKey: approvalSessionKey,
          reason: `Approve ${approvalLabel}`,
          systemSettingsService: biometricSettingsService,
          cacheTtlMs: 0,
        });
        if (!authResult.success) {
          return {
            handled: true,
            success: false,
            action: 'approve',
            toolExecutionId: latest.id,
            intentSource: 'regex',
            error: authResult.error ?? 'Touch ID is required to approve tools.',
          };
        }
      }

      try {
        const result = await this.approvePendingTool(latest.employeeId, latest.id);
        return {
          handled: true,
          success: !result.isError,
          action: 'approve',
          toolExecutionId: latest.id,
          intentSource: 'regex',
          result,
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          handled: true,
          success: false,
          action: 'approve',
          toolExecutionId: latest.id,
          intentSource: 'regex',
          error: errorMessage,
        };
      }
    }

    if (normalizedDirectIntent === 'reject' || normalizedDirectIntent === 'rejected') {
      const reason = message || 'Rejected by user message';
      try {
        await this.rejectPendingTool(latest.employeeId, latest.id, reason, {
        });
        return {
          handled: true,
          success: true,
          action: 'reject',
          toolExecutionId: latest.id,
          reason,
          intentSource: 'regex',
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          handled: true,
          success: false,
          action: 'reject',
          toolExecutionId: latest.id,
          reason,
          intentSource: 'regex',
          error: errorMessage,
        };
      }
    }

    // A normal text follow-up may arrive while a stale approval record still exists. Button and
    // command approval flows use the explicit words handled above; do not let the classifier turn
    // ordinary task instructions into an implicit rejection. Voice keeps classifier-backed intent.
    if (options.explicitIntentOnly === true) {
      return { handled: false, success: false };
    }

    const intentClassification = classifyApprovalIntent({ message, language: options.language });
    if (intentClassification.action === 'unknown') {
      // Voice approval flow contract: explicit approve -> approve, otherwise reject.
      // Text chat can opt into "ignore" so ambiguous follow-ups do not auto-reject
      // pending approvals and instead remain blocked for explicit user action.
      if (unknownIntentBehavior === 'ignore') {
        return { handled: false, success: false };
      }

      const fallbackReason = message || intentClassification.reason || 'Rejected by user message';
      try {
        await this.rejectPendingTool(latest.employeeId, latest.id, fallbackReason, {
        });
        if (DEBUG_REJECTION_REASON) {
          console.log('🔎 [RejectionReason] Rejected pending tool from unknown intent fallback', {
            sessionId,
            toolExecutionId: latest.id,
            reasonPreview: fallbackReason.slice(0, 120),
          });
        }
        return {
          handled: true,
          success: true,
          action: 'reject',
          toolExecutionId: latest.id,
          reason: fallbackReason,
          intentSource: intentClassification.source,
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          handled: true,
          success: false,
          action: 'reject',
          toolExecutionId: latest.id,
          reason: fallbackReason,
          intentSource: intentClassification.source,
          error: errorMessage,
        };
      }
    }
    const shouldApprove = intentClassification.action === 'approve';
    if (shouldApprove && isSavedCredentialApproval(latest))
      return { handled: true, success: false, action: 'approve', toolExecutionId: latest.id,
        intentSource: intentClassification.source, error: SAVED_CREDENTIAL_APPROVAL_REFUSAL };
    if (DEBUG_REJECTION_REASON) {
      console.log('🔎 [RejectionReason] resolvePendingApprovalFromUserMessage', {
        sessionId,
        toolExecutionId: latest.id,
        intentSource: intentClassification.source,
        intentConfidence: intentClassification.confidence,
        classifiedAction: intentClassification.action,
        shouldApprove,
        messagePreview: message.slice(0, 120),
      });
    }

    if (shouldApprove) {
      if (options.skipBiometricApproval !== true) {
        const biometricSettingsService =
          this.ports.systemSettingsService ??
          (() => {
            try {
              return container.resolve('SystemSettingsService') as SystemSettingsServiceLike;
            } catch {
              return undefined;
            }
          })();
        const approvalLabel =
          (typeof latest.presentation.displayName === 'string' &&
          latest.presentation.displayName.trim().length > 0
            ? latest.presentation.displayName.trim()
            : fallbackToolName) || 'tool execution';
        const approvalSessionKey = fallbackSessionId || `${latest.employeeId}:${latest.id}`;
        const authResult = await requireBiometricToolApproval({
          cacheKey: approvalSessionKey,
          reason: `Approve ${approvalLabel}`,
          systemSettingsService: biometricSettingsService,
          cacheTtlMs: 0,
        });
        if (!authResult.success) {
          return {
            handled: true,
            success: false,
            action: 'approve',
            toolExecutionId: latest.id,
            intentSource: intentClassification.source,
            error: authResult.error ?? 'Touch ID is required to approve tools.',
          };
        }
      }

      try {
        const result = await this.approvePendingTool(latest.employeeId, latest.id);
        return {
          handled: true,
          success: !result.isError,
          action: 'approve',
          toolExecutionId: latest.id,
          intentSource: intentClassification.source,
          result,
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          handled: true,
          success: false,
          action: 'approve',
          toolExecutionId: latest.id,
          intentSource: intentClassification.source,
          error: errorMessage,
        };
      }
    }

    const reason = intentClassification.reason || message || 'Rejected by user message';
    try {
      await this.rejectPendingTool(latest.employeeId, latest.id, reason, {
      });
      if (DEBUG_REJECTION_REASON) {
        console.log('🔎 [RejectionReason] Rejected pending tool from user message', {
          sessionId,
          toolExecutionId: latest.id,
          reasonPreview: reason.slice(0, 120),
        });
      }
      return {
        handled: true,
        success: true,
        action: 'reject',
        toolExecutionId: latest.id,
        reason,
        intentSource: intentClassification.source,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        handled: true,
        success: false,
        action: 'reject',
        toolExecutionId: latest.id,
        reason,
        intentSource: intentClassification.source,
        error: errorMessage,
      };
    }
  }
}
