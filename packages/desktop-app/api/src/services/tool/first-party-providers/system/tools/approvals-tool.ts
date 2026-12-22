import * as fs from 'fs';
import * as path from 'path';
import type { CallToolResult, NativeUserInputAnswers } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { PathManager } from '../../../../../utils/path-manager';
import type {
  PausedToolService,
  PendingApprovalEntry,
} from '../../../../../runtime/desktop-approvals';
import type { EmployeeManagementService } from '../../../../agent/employee-management-service';
import type { SystemSettingsService } from '../../../../system-settings-service';
import { requireBiometricToolApproval, userPresenceVerifiedApproval } from './biometric-approval';
import { isSavedCredentialApproval, SAVED_CREDENTIAL_APPROVAL_REFUSAL } from '../../../../agent/saved-credential-approval';

/**
 * Input types for p1_approvals tool
 */
type ApprovalsAction = 'list' | 'approve' | 'reject' | 'approve_all';

interface ListInput {
  action: 'list';
  sessionId?: string;
}

interface ApproveInput {
  action: 'approve';
  toolExecutionId?: string;
  reason?: string;
  sessionId?: string;
  manualActionId?: string;
  /** The answer when the request is a single question. */
  answer?: string;
  /** Answers keyed by question ID when the request asks several questions. */
  answers?: Record<string, string | string[]>;
}

interface RejectInput {
  action: 'reject';
  toolExecutionId?: string;
  reason: string;
  sessionId?: string;
}

interface ApproveAllInput {
  action: 'approve_all';
  reason?: string;
  sessionId?: string;
  /** Ignored. Only the dispatcher's userPresenceVerifiedApproval flag skips Touch ID. */
  skipTouchId?: boolean;
}

type ApprovalsInput = ListInput | ApproveInput | RejectInput | ApproveAllInput;

/**
 * Internal-only tool for managing pending tool approvals via voice commands.
 *
 * This tool is NOT registered in the default system-tools provider.
 * It is only available to the ephemeral intent-classifier agent for
 * voice-based tool approval workflows.
 *
 * Actions:
 * - list: List all pending tool approvals for the session
 * - approve: Approve a specific pending tool execution
 * - reject: Reject a pending tool execution with a reason
 * - approve_all: Approve all pending tool executions
 */
export class ApprovalsTool extends BaseTool {
  constructor(
    private employeeManagementService: EmployeeManagementService,
    private toolApprovalService: PausedToolService,
    private systemSettingsService?: SystemSettingsService
  ) {
    super();
  }

  get id(): string {
    return 'p1_approvals';
  }

  get displayName(): string {
    return 'Tool Approvals';
  }

  get shortDescription(): string {
    return 'Manage pending tool approvals';
  }

  get categories(): string[] {
    return ['System', 'Internal'];
  }

  async execute(args: ApprovalsInput, context?: ToolExecutionContext): Promise<CallToolResult> {
    // The profile-wide local SDK credential does not attest the automation's
    // originating chat or a human decision. Never let a claimed/hidden chat
    // sidestep the native self-approval boundary. Read-only listing remains available.
    if (args.action !== 'list' && context?.metadata?.localSdkOperator === true) {
      return this.createErrorResult(
        'Local SDK approval changes require an authenticated originating caller. Approve or reject in the Console (Notifications or the chat itself), or from another employee\'s chat.',
        { windowId: 'system' }
      );
    }
    const sessionId = args.sessionId || context?.sessionId;

    if (!sessionId) {
      return this.createErrorResult(
        'Missing sessionId - cannot determine which session to manage approvals for',
        {
          windowId: 'system',
        }
      );
    }

    switch (args.action) {
      case 'list':
        // 'hidden' is not a chat id; it lists across chats and is never "another computer's chat".
        return this.listPendingApprovals(sessionId,
          this.normalizeTargetSessionId(args.sessionId) !== null && args.sessionId !== context?.sessionId);
      case 'approve':
        return this.approveTool(
          sessionId,
          args.toolExecutionId,
          args.reason,
          args.manualActionId,
          context,
          args.answer,
          args.answers
        );
      case 'reject':
        return this.rejectTool(sessionId, args.toolExecutionId, args.reason, context);
      case 'approve_all':
        // Never read skipTouchId from the arguments: an agent can write any argument.
        // Only the app window's renderer, after its own Touch ID check, skips the prompt.
        return this.approveAllTools(
          sessionId,
          args.reason,
          (context as { [userPresenceVerifiedApproval]?: boolean } | undefined)?.[
            userPresenceVerifiedApproval
          ] === true,
          context
        );
      default: {
        const _exhaustiveCheck: never = args;
        return this.createErrorResult(`Unknown action: ${(args as any).action}`, {
          windowId: 'system',
        });
      }
    }
  }

  private normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private normalizeTargetSessionId(value: unknown): string | null {
    const normalized = this.normalizeNonEmptyString(value);
    if (!normalized || normalized === 'hidden') {
      return null;
    }
    return normalized;
  }

  private isSelfApprovalTarget(
    context: ToolExecutionContext | undefined,
    approval: PendingApprovalEntry,
    sessionId: string
  ): boolean {
    const executionEmployeeId = this.normalizeNonEmptyString(context?.employeeId);
    const executionSessionId = this.normalizeNonEmptyString(context?.sessionId);
    const targetEmployeeId = this.normalizeNonEmptyString(approval.employeeId);
    const targetSessionId =
      this.normalizeNonEmptyString(approval.sessionId) ?? this.normalizeNonEmptyString(sessionId);

    return Boolean(
      executionEmployeeId &&
      executionSessionId &&
      targetEmployeeId &&
      targetSessionId &&
      executionEmployeeId === targetEmployeeId &&
      executionSessionId === targetSessionId
    );
  }

  /** A held action that would enter a saved credential. Agents never approve
   * these, from any chat: the same agent could otherwise start the fill in one
   * chat and approve it from another. */
  private isSavedCredentialFill(approval: PendingApprovalEntry): boolean {
    return isSavedCredentialApproval(approval);
  }

  private createSelfApprovalError(action: 'approve' | 'approve_all'): CallToolResult {
    return this.createErrorResult(
      action === 'approve'
        ? 'Agents cannot approve their own pending tool executions for the same session.'
        : 'Agents cannot approve_all for their own pending tool executions in the same session.',
      { windowId: 'system' }
    );
  }

  /** True when any employee on this computer stores a chat with this id. */
  private chatExistsOnThisComputer(sessionId: string): boolean {
    const id = sessionId.trim();
    if (!id || id !== path.basename(id) || id === '.' || id === '..') return false;
    const userDataPath = PathManager.getUserDataPath();
    if (fs.existsSync(path.join(userDataPath, 'sessions', id))) return true;
    const agents = path.join(userDataPath, 'agents');
    try {
      return fs.readdirSync(agents).some(employee => fs.existsSync(path.join(agents, employee, 'sessions', id)));
    } catch {
      return false;
    }
  }

  private async loadPendingApprovalsForSession(sessionId: string): Promise<PendingApprovalEntry[]> {
    let pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);
    if (
      pendingApprovals.length === 0 &&
      typeof (this.toolApprovalService as PausedToolService).rehydratePendingApprovalsForSession ===
        'function'
    ) {
      pendingApprovals = await (
        this.toolApprovalService as PausedToolService
      ).rehydratePendingApprovalsForSession(sessionId);
    }
    return pendingApprovals;
  }

  private async deriveSessionIdForApproval(
    toolExecutionId: string | undefined
  ): Promise<string | null> {
    const normalizedToolExecutionId = this.normalizeNonEmptyString(toolExecutionId);
    if (!normalizedToolExecutionId) {
      return null;
    }

    const inMemoryEntry =
      typeof this.toolApprovalService.getPendingApproval === 'function'
        ? this.toolApprovalService.getPendingApproval(normalizedToolExecutionId)
        : null;
    const inMemorySessionId = this.normalizeTargetSessionId(inMemoryEntry?.sessionId);
    if (inMemorySessionId) {
      return inMemorySessionId;
    }

    const recovered =
      await this.toolApprovalService.rehydratePendingApproval(normalizedToolExecutionId);
    return this.normalizeTargetSessionId(recovered?.sessionId);
  }

  private getGlobalPendingApprovals(): PendingApprovalEntry[] {
    return this.toolApprovalService
      .listAllPendingApprovals()
      .filter(entry => entry.status === 'pending');
  }

  private async resolveSessionScopedPendingApprovals(options: {
    sessionId?: string;
    toolExecutionId?: string;
  }): Promise<{ sessionId: string | null; pendingApprovals: PendingApprovalEntry[] }> {
    let effectiveSessionId = this.normalizeTargetSessionId(options.sessionId);
    let pendingApprovals = effectiveSessionId
      ? await this.loadPendingApprovalsForSession(effectiveSessionId)
      : [];

    const normalizedToolExecutionId = this.normalizeNonEmptyString(options.toolExecutionId);
    if (
      normalizedToolExecutionId &&
      pendingApprovals.every(entry => entry.id !== normalizedToolExecutionId)
    ) {
      const derivedSessionId = await this.deriveSessionIdForApproval(normalizedToolExecutionId);
      if (derivedSessionId && derivedSessionId !== effectiveSessionId) {
        effectiveSessionId = derivedSessionId;
        pendingApprovals = await this.loadPendingApprovalsForSession(derivedSessionId);
      }
    }

    if (!effectiveSessionId) {
      const globalPendingApprovals = this.getGlobalPendingApprovals();
      if (normalizedToolExecutionId) {
        const match = globalPendingApprovals.find(entry => entry.id === normalizedToolExecutionId);
        const matchSessionId = this.normalizeTargetSessionId(match?.sessionId);
        if (matchSessionId) {
          effectiveSessionId = matchSessionId;
          pendingApprovals = await this.loadPendingApprovalsForSession(matchSessionId);
        }
      } else {
        const uniqueSessionIds = Array.from(
          new Set(
            globalPendingApprovals
              .map(entry => this.normalizeTargetSessionId(entry.sessionId))
              .filter((value): value is string => Boolean(value))
          )
        );
        if (uniqueSessionIds.length === 1) {
          effectiveSessionId = uniqueSessionIds[0]!;
          pendingApprovals = await this.loadPendingApprovalsForSession(effectiveSessionId);
        }
      }
    }

    return {
      sessionId: effectiveSessionId,
      pendingApprovals,
    };
  }

  /**
   * List all pending tool approvals for the session
   */
  private async listPendingApprovals(sessionId: string, namedChat = false): Promise<CallToolResult> {
    try {
      const { sessionId: effectiveSessionId, pendingApprovals } =
        await this.resolveSessionScopedPendingApprovals({ sessionId });

      // Approvals are read on the computer that owns the chat. An empty answer for a
      // chat this computer does not hold looked like "nothing is waiting".
      if (namedChat && pendingApprovals.length === 0 && !this.chatExistsOnThisComputer(sessionId)) {
        console.warn('[ApprovalsTool] list refused: chat not on this computer', { sessionId: sessionId.slice(0, 128) });
        return this.createErrorResult(
          `No chat on this computer matches ${sessionId.slice(0, 128)}. Run this on the computer that owns the chat.`,
          { windowId: 'system' }
        );
      }

      const summaries = pendingApprovals.map(entry => ({
        id: entry.id,
        toolName: entry.toolName,
        displayName: entry.presentation.displayName || entry.toolName,
        requestedAt: entry.requestedAt,
        employeeId: entry.employeeId,
        sessionId: this.normalizeTargetSessionId(entry.sessionId) ?? effectiveSessionId,
        kind: entry.userInputRequest ? 'question' : 'approval',
        ...(typeof entry.approvalRequest === 'string' && entry.approvalRequest.trim()
          ? { approvalRequest: entry.approvalRequest.trim().slice(0, 500) }
          : {}),
        ...(entry.userInputRequest
          ? {
              questions: entry.userInputRequest.questions.map(question => ({
                id: question.id,
                header: question.header,
                question: question.question,
                ...(question.options?.length ? { options: question.options.map(option => option.label) } : {}),
                ...(question.isSecret ? { isSecret: true } : {}),
              })),
            }
          : {}),
      }));

      const message =
        pendingApprovals.length === 0
          ? 'No pending tool approvals for this session.'
          : `Found ${pendingApprovals.length} pending approval(s):\n${summaries.map((s, i) => `${i + 1}. ${s.displayName} (ID: ${s.id})${s.approvalRequest ? `: ${s.approvalRequest}` : ''}${s.questions ? ` asks: ${s.questions.map(q => `[${q.id}] ${q.question}`).join(' ')}` : ''}`).join('\n')}`;

      return this.createSuccessResult(
        {
          action: 'list',
          success: true,
          pendingApprovals: summaries,
          count: pendingApprovals.length,
        },
        'system',
        message
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list pending approvals: ${errorMessage}`, {
        windowId: 'system',
      });
    }
  }

  /**
   * Approve a specific tool or the most recent pending tool
   */
  private async approveTool(
    sessionId: string,
    toolExecutionId: string | undefined,
    reason: string | undefined,
    manualActionId: string | undefined,
    context?: ToolExecutionContext,
    answer?: unknown,
    answers?: unknown
  ): Promise<CallToolResult> {
    try {
      const { sessionId: effectiveSessionId, pendingApprovals: initialPendingApprovals } =
        await this.resolveSessionScopedPendingApprovals({
          sessionId,
          toolExecutionId,
        });
      let pendingApprovals = initialPendingApprovals;

      if (
        toolExecutionId &&
        effectiveSessionId &&
        pendingApprovals.every(p => p.id !== toolExecutionId)
      ) {
        const recovered = await this.rehydratePendingApproval(effectiveSessionId, toolExecutionId);
        if (recovered) {
          pendingApprovals = await this.loadPendingApprovalsForSession(effectiveSessionId);
        }
      }

      if (pendingApprovals.length === 0) {
        const message = toolExecutionId
          ? `Tool execution ID "${toolExecutionId}" is already resolved; no pending approval remains.`
          : 'No pending tool approvals remain; nothing to approve.';
        return this.createSuccessResult(
          {
            action: 'approve',
            success: true,
            alreadyResolved: true,
            toolExecutionId: toolExecutionId ?? null,
            message,
          },
          'system',
          message
        );
      }

      // Find the target approval
      let targetApproval: PendingApprovalEntry;
      if (toolExecutionId) {
        const found = pendingApprovals.find(p => p.id === toolExecutionId);
        if (!found) {
          const message = `Tool execution ID "${toolExecutionId}" is already resolved; no pending approval remains.`;
          return this.createSuccessResult(
            {
              action: 'approve',
              success: true,
              alreadyResolved: true,
              toolExecutionId,
              message,
            },
            'system',
            message
          );
        }
        targetApproval = found;
      } else {
        // Approve the most recent pending tool
        targetApproval = pendingApprovals[pendingApprovals.length - 1];
      }

      const targetSessionId =
        effectiveSessionId ??
        this.normalizeTargetSessionId(targetApproval.sessionId) ??
        this.normalizeTargetSessionId(sessionId) ??
        'hidden';

      if (this.isSelfApprovalTarget(context, targetApproval, targetSessionId)) {
        return this.createSelfApprovalError('approve');
      }
      if (this.isSavedCredentialFill(targetApproval))
        return this.createErrorResult(SAVED_CREDENTIAL_APPROVAL_REFUSAL);

      let userInputAnswers: NativeUserInputAnswers | undefined;
      if (targetApproval.userInputRequest) {
        const built = this.buildUserInputAnswers(targetApproval, answer, answers);
        if ('error' in built) return this.createErrorResult(built.error, { windowId: 'system' });
        userInputAnswers = built.answers;
      } else if (answer !== undefined || answers !== undefined) {
        return this.createErrorResult('This request is not a question. Approve it without an answer.', {
          windowId: 'system',
        });
      }

      const authResult = await requireBiometricToolApproval({
        cacheKey: targetSessionId,
        reason: `Approve ${targetApproval.presentation.displayName || targetApproval.toolName}`,
        systemSettingsService: this.systemSettingsService,
        cacheTtlMs: 0,
      });
      if (!authResult.success) {
        return this.createErrorResult(
          authResult.error ?? 'Touch ID is required to approve tools.',
          {
            windowId: 'system',
          }
        );
      }

      // Call the existing approval method
      const result = await this.employeeManagementService.approvePendingTool(
        targetApproval.employeeId,
        targetApproval.id,
        manualActionId,
        undefined,
        undefined,
        userInputAnswers
      );

      this.logExecution('approve', {
        toolExecutionId: targetApproval.id,
        toolName: targetApproval.presentation.displayName || targetApproval.toolName,
        reason,
        manualActionId,
      });

      return this.createSuccessResult(
        {
          action: 'approve',
          success: true,
          toolExecutionId: targetApproval.id,
          toolName: targetApproval.presentation.displayName || targetApproval.toolName,
          message: `Approved tool: ${targetApproval.presentation.displayName || targetApproval.toolName}`,
        },
        'system',
        `Approved tool: ${targetApproval.presentation.displayName || targetApproval.toolName}${reason ? ` (Reason: ${reason})` : ''}`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to approve tool: ${errorMessage}`, {
        windowId: 'system',
      });
    }
  }

  /**
   * Reject a specific tool or the most recent pending tool
   */
  private async rejectTool(
    sessionId: string,
    toolExecutionId: string | undefined,
    reason: string,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { sessionId: effectiveSessionId, pendingApprovals: initialPendingApprovals } =
        await this.resolveSessionScopedPendingApprovals({
          sessionId,
          toolExecutionId,
        });
      let pendingApprovals = initialPendingApprovals;

      if (
        toolExecutionId &&
        effectiveSessionId &&
        pendingApprovals.every(p => p.id !== toolExecutionId)
      ) {
        const recovered = await this.rehydratePendingApproval(effectiveSessionId, toolExecutionId);
        if (recovered) {
          pendingApprovals = await this.loadPendingApprovalsForSession(effectiveSessionId);
        }
      }

      if (pendingApprovals.length === 0) {
        const message = toolExecutionId
          ? `Tool execution ID "${toolExecutionId}" is already resolved; no pending approval remains.`
          : 'No pending tool approvals remain; nothing to reject.';
        return this.createSuccessResult(
          {
            action: 'reject',
            success: true,
            alreadyResolved: true,
            toolExecutionId: toolExecutionId ?? null,
            reason,
            message,
          },
          'system',
          message
        );
      }

      // Find the target approval
      let targetApproval: PendingApprovalEntry;
      if (toolExecutionId) {
        const found = pendingApprovals.find(p => p.id === toolExecutionId);
        if (!found) {
          const message = `Tool execution ID "${toolExecutionId}" is already resolved; no pending approval remains.`;
          return this.createSuccessResult(
            {
              action: 'reject',
              success: true,
              alreadyResolved: true,
              toolExecutionId,
              reason,
              message,
            },
            'system',
            message
          );
        }
        targetApproval = found;
      } else {
        // Reject the most recent pending tool
        targetApproval = pendingApprovals[pendingApprovals.length - 1];
      }

      const targetSessionId =
        effectiveSessionId ??
        this.normalizeTargetSessionId(targetApproval.sessionId) ??
        this.normalizeTargetSessionId(sessionId) ??
        'hidden';

      // A rejection ends a native question's turn without delivering the reason.
      if (targetApproval.userInputRequest) {
        return this.createErrorResult(
          'This is a question: rejecting it ends the turn and the agent never sees the reason. ' +
            'Approve it with answer (or answers keyed by question ID) instead.',
          { windowId: 'system' }
        );
      }

      // No Touch ID required for rejections - only approves need authentication

      // Call the existing rejection method
      await this.employeeManagementService.rejectPendingTool(
        targetApproval.employeeId,
        targetApproval.id,
        reason,
        {
        }
      );

      this.logExecution('reject', {
        toolExecutionId: targetApproval.id,
        toolName: targetApproval.presentation.displayName || targetApproval.toolName,
        reason,
      });

      return this.createSuccessResult(
        {
          action: 'reject',
          success: true,
          toolExecutionId: targetApproval.id,
          toolName: targetApproval.presentation.displayName || targetApproval.toolName,
          reason,
        },
        'system',
        JSON.stringify({
          action: 'reject',
          success: true,
          toolExecutionId: targetApproval.id,
          toolName: targetApproval.presentation.displayName || targetApproval.toolName,
          reason,
        })
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to reject tool: ${errorMessage}`, {
        windowId: 'system',
      });
    }
  }

  /**
   * Approve all pending tools for the session
   */
  private async approveAllTools(
    sessionId: string,
    reason: string | undefined,
    userPresenceVerified: boolean,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Ensure storage is loaded before listing - fixes race condition during HMR/restart
      await this.toolApprovalService.ensureStorageLoaded();
      const resolvedScope = await this.resolveSessionScopedPendingApprovals({ sessionId });
      const effectiveSessionId = resolvedScope.sessionId;
      const pendingApprovals = resolvedScope.pendingApprovals;

      if (pendingApprovals.length === 0 && !effectiveSessionId) {
        const globalPending = this.getGlobalPendingApprovals();
        const uniqueSessionIds = Array.from(
          new Set(
            globalPending
              .map(entry => this.normalizeTargetSessionId(entry.sessionId))
              .filter((value): value is string => Boolean(value))
          )
        );
        if (uniqueSessionIds.length > 1) {
          return this.createErrorResult(
            'Multiple pending approval sessions exist. Specify sessionId to approve all tools.',
            { windowId: 'system' }
          );
        }
      }

      if (pendingApprovals.length === 0) {
        const message = 'No pending tool approvals to approve.';

        return this.createSuccessResult(
          {
            action: 'approve_all',
            success: true,
            approvedCount: 0,
            approvedTools: [],
            agentModeEnabled: false,
            message,
          },
          'system',
          message
        );
      }

      if (!userPresenceVerified) {
        const authResult = await requireBiometricToolApproval({
          cacheKey: effectiveSessionId ?? 'global-pending-approvals',
          reason: 'Approve all tools',
          systemSettingsService: this.systemSettingsService,
          cacheTtlMs: 0,
        });
        if (!authResult.success) {
          return this.createErrorResult(
            authResult.error ?? 'Touch ID is required to approve tools.',
            { windowId: 'system' }
          );
        }
      }

      const approvedTools: string[] = [];
      const errors: string[] = [];


      const resolvePendingBatch = () => {
        const batch = effectiveSessionId
          ? this.toolApprovalService.listPendingApprovalsForSession(effectiveSessionId)
          : this.getGlobalPendingApprovals();
        return batch.filter(entry => entry.status === 'pending');
      };

      if (
        pendingApprovals.some(approval =>
          this.isSelfApprovalTarget(
            context,
            approval,
            effectiveSessionId ??
              this.normalizeTargetSessionId(approval.sessionId) ??
              this.normalizeTargetSessionId(sessionId) ??
              'hidden'
          )
        )
      ) {
        return this.createSelfApprovalError('approve_all');
      }
      if (pendingApprovals.some(approval => this.isSavedCredentialFill(approval)))
        return this.createErrorResult('Entering a saved password is approved by a person in the Aglit app, not by an agent. Approve the other requests one at a time.');

      // Approve only the requests covered by this decision.
      const pendingBatch = pendingApprovals;
      for (const approval of pendingBatch) {
        try {
          await this.employeeManagementService.approvePendingTool(approval.employeeId, approval.id);
          approvedTools.push(approval.presentation.displayName || approval.toolName);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          // Benign race: approval may have been auto-resolved before this decision.
          if (errMsg.toLowerCase().includes('not found')) {
            continue;
          }
          errors.push(`${approval.presentation.displayName || approval.toolName}: ${errMsg}`);
        }
      }

      const remainingPendingApprovals = resolvePendingBatch();
      const remainingPendingCount = remainingPendingApprovals.length;

      this.logExecution('approve_all', {
        approvedCount: approvedTools.length,
        errorCount: errors.length,
        reason,
      });

      const approvedSummary = approvedTools.length > 0 ? approvedTools.join(', ') : 'None';
      const errorSummary = errors.length > 0 ? errors.join('; ') : 'None';
      const message =
        errors.length > 0 || remainingPendingCount > 0
          ? `Approved ${approvedTools.length} tool(s), ${errors.length} failed${remainingPendingCount > 0 ? `, ${remainingPendingCount} still pending` : ''}:\n- Approved: ${approvedSummary}\n- Errors: ${errorSummary}`
          : `Approved all ${approvedTools.length} pending tool(s): ${approvedSummary}${reason ? ` (Reason: ${reason})` : ''}.`;

      return this.createSuccessResult(
        {
          action: 'approve_all',
          success: errors.length === 0 && remainingPendingCount === 0,
          approvedCount: approvedTools.length,
          approvedTools,
          remainingPendingCount,
          agentModeEnabled: false,
          message,
        },
        'system',
        message
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to approve all tools: ${errorMessage}`, {
        windowId: 'system',
      });
    }
  }

  /**
   * Build native answers for a question request. A question is answered, never
   * approved blank: an empty approval or a rejection reason never reaches the agent.
   */
  private buildUserInputAnswers(
    entry: PendingApprovalEntry,
    answer: unknown,
    answers: unknown
  ): { answers: NativeUserInputAnswers } | { error: string } {
    const questions = entry.userInputRequest?.questions ?? [];
    if (questions.some(question => question.isSecret === true)) {
      return { error: 'This question asks for a secret. Answer it in the original chat.' };
    }
    const result: NativeUserInputAnswers = {};
    const clean = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    if (answers !== undefined) {
      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
        return { error: 'answers must map each question ID to its answer.' };
      }
      for (const [id, value] of Object.entries(answers as Record<string, unknown>)) {
        if (!questions.some(question => question.id === id)) {
          return { error: `Unknown question ID "${id}".` };
        }
        const list = (Array.isArray(value) ? value : [value]).map(clean);
        if (!list.length || list.some(item => !item || item.length > 4000)) {
          return { error: `The answer to "${id}" must contain 1-4000 characters.` };
        }
        result[id] = { answers: list };
      }
    } else if (clean(answer)) {
      if (questions.length !== 1) {
        return { error: `This request has ${questions.length} questions. Pass answers keyed by question ID.` };
      }
      if (clean(answer).length > 4000) return { error: 'The answer must contain 1-4000 characters.' };
      result[questions[0]!.id] = { answers: [clean(answer)] };
    }
    const missing = questions.filter(question => !result[question.id]).map(question => question.id);
    if (missing.length) {
      return {
        error: `This is a question, so approve it with an answer (missing: ${missing.join(', ')}). ` +
          'Pass answer for a single question, or answers keyed by question ID.',
      };
    }
    return { answers: result };
  }

  private async rehydratePendingApproval(
    sessionId: string | undefined,
    toolExecutionId: string
  ): Promise<PendingApprovalEntry | null> {
    return this.toolApprovalService.rehydratePendingApproval(toolExecutionId, { sessionId });
  }
}
