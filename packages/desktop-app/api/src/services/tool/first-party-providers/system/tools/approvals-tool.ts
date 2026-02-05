import * as path from 'path';
import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import type {
  PausedToolService,
  PendingApprovalEntry,
} from '../../../../agent/paused-tool-service';
import type { AgentManagementService } from '../../../../agent/agent-management-service';
import type { SystemSettingsService } from '../../../../system-settings-service';
import { setSessionAutoApproveTools } from '../../../../chat/chat-orchestrator-service';
import { updateSessionAgentMode } from '../../../../chat/chat-history-service';
import { PathManager } from '../../../../../utils/path-manager';
import { getFetch } from '../../../../../utils/fetch';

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
  private static readonly TOUCH_ID_TTL_MS = 0;
  private static readonly TOUCH_ID_PROMPT_TIMEOUT_MS = 20000;
  private static readonly touchIdAuthCache = new Map<string, number>();

  constructor(
    private agentManagementService: AgentManagementService,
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
        return this.listPendingApprovals(sessionId);
      case 'approve':
        return this.approveTool(sessionId, args.toolExecutionId, args.reason, context);
      case 'reject':
        return this.rejectTool(sessionId, args.toolExecutionId, args.reason, context);
      case 'approve_all':
        return this.approveAllTools(sessionId, args.reason, args.skipTouchId, context);
      default: {
        const _exhaustiveCheck: never = args;
        return this.createErrorResult(`Unknown action: ${(args as any).action}`, {
          windowId: 'system',
        });
      }
    }
  }

  /**
   * List all pending tool approvals for the session
   */
  private async listPendingApprovals(sessionId: string): Promise<CallToolResult> {
    try {
      const pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);

      const summaries = pendingApprovals.map(entry => ({
        id: entry.id,
        toolName: entry.toolName,
        displayName: entry.displayName || entry.toolName,
        requestedAt: entry.requestedAt,
        agentId: entry.agentId,
      }));

      const message =
        pendingApprovals.length === 0
          ? 'No pending tool approvals for this session.'
          : `Found ${pendingApprovals.length} pending approval(s):\n${summaries.map((s, i) => `${i + 1}. ${s.displayName} (ID: ${s.id})`).join('\n')}`;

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
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);

      if (pendingApprovals.length === 0) {
        return this.createErrorResult('No pending tool approvals to approve.', {
          windowId: 'system',
        });
      }

      // Find the target approval
      let targetApproval: PendingApprovalEntry;
      if (toolExecutionId) {
        const found = pendingApprovals.find(p => p.id === toolExecutionId);
        if (!found) {
          return this.createErrorResult(
            `Tool execution ID "${toolExecutionId}" not found in pending approvals.`,
            { windowId: 'system' }
          );
        }
        targetApproval = found;
      } else {
        // Approve the most recent pending tool
        targetApproval = pendingApprovals[pendingApprovals.length - 1];
      }

      const authResult = await this.requireTouchIdAuth(
        sessionId,
        `Approve ${targetApproval.displayName || targetApproval.toolName}`
      );
      if (!authResult.success) {
        return this.createErrorResult(
          authResult.error ?? 'Touch ID is required to approve tools.',
          {
            windowId: 'system',
          }
        );
      }

      // Call the existing approval method
      const result = await this.agentManagementService.approvePendingTool(
        targetApproval.agentId,
        targetApproval.id,
        {
          toolName: targetApproval.resolvedToolId || targetApproval.toolName,
          arguments: targetApproval.arguments,
          sessionId,
        }
      );

      this.logExecution('approve', {
        toolExecutionId: targetApproval.id,
        toolName: targetApproval.displayName || targetApproval.toolName,
        reason,
      });

      return this.createSuccessResult(
        {
          action: 'approve',
          success: true,
          toolExecutionId: targetApproval.id,
          toolName: targetApproval.displayName || targetApproval.toolName,
          message: `Approved tool: ${targetApproval.displayName || targetApproval.toolName}`,
        },
        'system',
        `Approved tool: ${targetApproval.displayName || targetApproval.toolName}${reason ? ` (Reason: ${reason})` : ''}`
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
      const pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);

      if (pendingApprovals.length === 0) {
        return this.createErrorResult('No pending tool approvals to reject.', {
          windowId: 'system',
        });
      }

      // Find the target approval
      let targetApproval: PendingApprovalEntry;
      if (toolExecutionId) {
        const found = pendingApprovals.find(p => p.id === toolExecutionId);
        if (!found) {
          return this.createErrorResult(
            `Tool execution ID "${toolExecutionId}" not found in pending approvals.`,
            { windowId: 'system' }
          );
        }
        targetApproval = found;
      } else {
        // Reject the most recent pending tool
        targetApproval = pendingApprovals[pendingApprovals.length - 1];
      }

      // No Touch ID required for rejections - only approves need authentication

      // Call the existing rejection method
      await this.agentManagementService.rejectPendingTool(
        targetApproval.agentId,
        targetApproval.id,
        reason,
        {
          fallbackToolInfo: {
            toolName: targetApproval.resolvedToolId || targetApproval.toolName,
            arguments: targetApproval.arguments,
            sessionId,
          },
        }
      );

      this.logExecution('reject', {
        toolExecutionId: targetApproval.id,
        toolName: targetApproval.displayName || targetApproval.toolName,
        reason,
      });

      return this.createSuccessResult(
        {
          action: 'reject',
          success: true,
          toolExecutionId: targetApproval.id,
          toolName: targetApproval.displayName || targetApproval.toolName,
          reason,
          message: `Rejected tool: ${targetApproval.displayName || targetApproval.toolName}`,
        },
        'system',
        `Rejected tool: ${targetApproval.displayName || targetApproval.toolName}. Reason: ${reason}`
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
    skipTouchId: boolean | undefined,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Ensure storage is loaded before listing - fixes race condition during HMR/restart
      await this.toolApprovalService.ensureStorageLoaded();
      let pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);

      // Debug: log what we're looking for and what we found
      console.log(`🔍 [ApprovalsTool] approve_all called for sessionId: ${sessionId}`);
      console.log(
        `🔍 [ApprovalsTool] Found ${pendingApprovals.length} pending approvals for this session`
      );
      // Log all pending approvals in memory (not filtered by session)
      const allPending = this.toolApprovalService.listAllPendingApprovals();
      console.log(`🔍 [ApprovalsTool] Total pending approvals in memory: ${allPending.length}`);
      if (allPending.length > 0) {
        console.log(
          `🔍 [ApprovalsTool] All pending approvals:`,
          allPending.map(p => ({
            id: p.id.slice(0, 8),
            sessionId: p.sessionId,
            toolName: p.toolName,
            status: p.status,
          }))
        );
      }

      if (pendingApprovals.length === 0) {
        const fallbackAgentId = context?.agentId;
        if (fallbackAgentId) {
          const allPending = this.toolApprovalService.listAllPendingApprovals();
          const fallback = allPending.filter(
            entry =>
              entry.agentId === fallbackAgentId &&
              (entry.sessionId === sessionId || !entry.sessionId)
          );
          if (fallback.length > 0) {
            pendingApprovals = fallback;
          }
        }
      }

      if (pendingApprovals.length === 0) {
        const agentId = context?.agentId;
        let agentModeEnabled = false;
        if (agentId) {
          try {
            setSessionAutoApproveTools(sessionId, true);
            const sessionPath = path.join(
              PathManager.getUserDataPath(),
              'agents',
              agentId,
              'sessions',
              sessionId
            );
            await updateSessionAgentMode(sessionPath, { autoApproveTools: true });
            agentModeEnabled = true;
            console.log(
              `[ApprovalsTool] Autopilot enabled (autoApproveTools=true) for session ${sessionId}`
            );
          } catch (err) {
            console.warn(`[ApprovalsTool] Failed to enable autopilot: ${err}`);
          }
        }

        const message = agentModeEnabled
          ? 'No pending tool approvals. Autopilot enabled.'
          : 'No pending tool approvals to approve.';

        return this.createSuccessResult(
          {
            action: 'approve_all',
            success: true,
            approvedCount: 0,
            approvedTools: [],
            agentModeEnabled,
            message,
          },
          'system',
          message
        );
      }

      if (!skipTouchId) {
        const authResult = await this.requireTouchIdAuth(sessionId, 'Approve all tools');
        if (!authResult.success) {
          return this.createErrorResult(
            authResult.error ?? 'Touch ID is required to approve tools.',
            { windowId: 'system' }
          );
        }
      }

      const approvedTools: string[] = [];
      const errors: string[] = [];

      // Approve each pending tool
      for (const approval of pendingApprovals) {
        try {
          await this.agentManagementService.approvePendingTool(approval.agentId, approval.id, {
            toolName: approval.resolvedToolId || approval.toolName,
            arguments: approval.arguments,
            sessionId,
          });
          approvedTools.push(approval.displayName || approval.toolName);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          errors.push(`${approval.displayName || approval.toolName}: ${errMsg}`);
        }
      }

      // Enable agent mode so future tools auto-execute without approval
      // Get agentId from context or from the first pending approval
      const agentId = pendingApprovals[0]?.agentId || context?.agentId;
      if (approvedTools.length > 0) {
        try {
          setSessionAutoApproveTools(sessionId, true);
          if (agentId) {
            const sessionPath = path.join(
              PathManager.getUserDataPath(),
              'agents',
              agentId,
              'sessions',
              sessionId
            );
            await updateSessionAgentMode(sessionPath, { autoApproveTools: true });
          }
          console.log(
            `[ApprovalsTool] Autopilot enabled (autoApproveTools=true) for session ${sessionId}`
          );
        } catch (err) {
          // Non-fatal: log but don't fail the approve_all action
          console.warn(`[ApprovalsTool] Failed to enable autopilot: ${err}`);
        }
      }

      this.logExecution('approve_all', {
        approvedCount: approvedTools.length,
        errorCount: errors.length,
        reason,
      });

      const agentModeEnabled = approvedTools.length > 0;
      const agentModeNote = agentModeEnabled ? ' Autopilot enabled.' : '';
      const message =
        errors.length > 0
          ? `Approved ${approvedTools.length} tool(s), ${errors.length} failed:\n- Approved: ${approvedTools.join(', ')}\n- Errors: ${errors.join('; ')}`
          : `Approved all ${approvedTools.length} pending tool(s): ${approvedTools.join(', ')}${reason ? ` (Reason: ${reason})` : ''}.${agentModeNote}`;

      return this.createSuccessResult(
        {
          action: 'approve_all',
          success: errors.length === 0,
          approvedCount: approvedTools.length,
          approvedTools,
          agentModeEnabled,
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

  private async requireTouchIdAuth(
    sessionId: string,
    reason: string
  ): Promise<{ success: boolean; error?: string }> {
    // Check if biometric approval is disabled in settings
    if (this.systemSettingsService) {
      const enabled = await this.systemSettingsService.isBiometricToolApprovalEnabled();
      if (!enabled) {
        return { success: true };
      }
    }

    if (process.env.NODE_ENV === 'test' || process.env.AGLIT_SKIP_TOUCH_ID === 'true') {
      return { success: true };
    }

    if (process.platform !== 'darwin') {
      return { success: true };
    }

    const lastAuthAt = ApprovalsTool.touchIdAuthCache.get(sessionId) ?? 0;
    if (Date.now() - lastAuthAt < ApprovalsTool.TOUCH_ID_TTL_MS) {
      return { success: true };
    }

    const attemptElectronPrompt = async (): Promise<boolean> => {
      try {
        const { systemPreferences } = await import('electron');
        if (!systemPreferences?.canPromptTouchID?.()) {
          return false;
        }
        await systemPreferences.promptTouchID(reason || 'Approve tool execution');
        return true;
      } catch {
        return false;
      }
    };

    const attemptBridgePrompt = async (): Promise<boolean> => {
      const port = process.env.ELECTRON_BRIDGE_PORT || '49120';
      const fetch = await getFetch();
      try {
        const response = await fetch(`http://127.0.0.1:${port}/bridge/touch-id`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason }),
        });
        if (!response.ok) {
          return false;
        }
        const payload = (await response.json()) as { success?: boolean } | undefined;
        return payload?.success === true;
      } catch {
        return false;
      }
    };

    const withTimeout = async (attempt: () => Promise<boolean>): Promise<boolean> => {
      const timeoutMs = ApprovalsTool.TOUCH_ID_PROMPT_TIMEOUT_MS;
      return await Promise.race([
        attempt(),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), timeoutMs)),
      ]);
    };

    const success =
      (await withTimeout(attemptElectronPrompt)) || (await withTimeout(attemptBridgePrompt));
    if (!success) {
      return { success: false, error: 'Touch ID is required to approve tools.' };
    }

    ApprovalsTool.touchIdAuthCache.set(sessionId, Date.now());
    return { success: true };
  }
}
