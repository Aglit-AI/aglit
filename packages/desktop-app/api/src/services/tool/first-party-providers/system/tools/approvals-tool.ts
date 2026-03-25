import fs from 'fs';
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
import { requireBiometricToolApproval } from './biometric-approval';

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
        return this.approveTool(
          sessionId,
          args.toolExecutionId,
          args.reason,
          args.manualActionId,
          context
        );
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
        displayName: entry.presentation.displayName || entry.toolName,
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
    manualActionId: string | undefined,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      let pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);

      if (toolExecutionId && pendingApprovals.every(p => p.id !== toolExecutionId)) {
        const recovered = await this.rehydratePendingApproval(sessionId, toolExecutionId);
        if (recovered) {
          pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);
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

      const authResult = await requireBiometricToolApproval({
        cacheKey: sessionId,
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
      const result = await this.agentManagementService.approvePendingTool(
        targetApproval.agentId,
        targetApproval.id,
        {
          toolName: targetApproval.presentation.resolvedToolId || targetApproval.toolName,
          arguments: targetApproval.arguments,
          sessionId,
        },
        manualActionId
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
      let pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);

      if (toolExecutionId && pendingApprovals.every(p => p.id !== toolExecutionId)) {
        const recovered = await this.rehydratePendingApproval(sessionId, toolExecutionId);
        if (recovered) {
          pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);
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

      // No Touch ID required for rejections - only approves need authentication

      // Call the existing rejection method
      await this.agentManagementService.rejectPendingTool(
        targetApproval.agentId,
        targetApproval.id,
        reason,
        {
          fallbackToolInfo: {
            toolName: targetApproval.presentation.resolvedToolId || targetApproval.toolName,
            arguments: targetApproval.arguments,
            sessionId,
          },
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
        const authResult = await requireBiometricToolApproval({
          cacheKey: sessionId,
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
      const attemptedApprovalIds = new Set<string>();

      const resolvePendingBatch = () => {
        let batch = this.toolApprovalService.listPendingApprovalsForSession(sessionId);
        if (batch.length === 0 && context?.agentId) {
          const fallback = this.toolApprovalService
            .listAllPendingApprovals()
            .filter(
              entry =>
                entry.agentId === context.agentId &&
                (entry.sessionId === sessionId || !entry.sessionId)
            );
          if (fallback.length > 0) {
            batch = fallback;
          }
        }
        return batch.filter(entry => entry.status === 'pending');
      };

      // Enable autopilot before approving the batch so any child approvals spawned by
      // wrapper-resolution are auto-approved instead of leaving a straggler dialog.
      const agentId = pendingApprovals[0]?.agentId || context?.agentId;
      let agentModeEnabled = false;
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
        agentModeEnabled = true;
        console.log(
          `[ApprovalsTool] Autopilot enabled (autoApproveTools=true) for session ${sessionId}`
        );
      } catch (err) {
        console.warn(`[ApprovalsTool] Failed to enable autopilot: ${err}`);
      }

      // Drain pending approvals in multiple passes because approving one wrapper may
      // synchronously/asynchronously produce another pending entry in the same session.
      const MAX_APPROVE_ALL_PASSES = 6;
      for (let pass = 0; pass < MAX_APPROVE_ALL_PASSES; pass += 1) {
        const pendingBatch = resolvePendingBatch().filter(
          entry => !attemptedApprovalIds.has(entry.id)
        );
        if (pendingBatch.length === 0) {
          break;
        }
        for (const approval of pendingBatch) {
          attemptedApprovalIds.add(approval.id);
          try {
            await this.agentManagementService.approvePendingTool(approval.agentId, approval.id, {
              toolName: approval.presentation.resolvedToolId || approval.toolName,
              arguments: approval.arguments,
              sessionId,
            });
            approvedTools.push(approval.presentation.displayName || approval.toolName);
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            // Benign race: approval may have been auto-resolved while approve_all was draining.
            if (errMsg.toLowerCase().includes('not found')) {
              continue;
            }
            errors.push(`${approval.presentation.displayName || approval.toolName}: ${errMsg}`);
          }
        }
      }

      const remainingPendingApprovals = resolvePendingBatch();
      const remainingPendingCount = remainingPendingApprovals.length;

      this.logExecution('approve_all', {
        approvedCount: approvedTools.length,
        errorCount: errors.length,
        reason,
      });

      const agentModeNote = agentModeEnabled ? ' Autopilot enabled.' : '';
      const approvedSummary = approvedTools.length > 0 ? approvedTools.join(', ') : 'None';
      const errorSummary = errors.length > 0 ? errors.join('; ') : 'None';
      const message =
        errors.length > 0 || remainingPendingCount > 0
          ? `Approved ${approvedTools.length} tool(s), ${errors.length} failed${remainingPendingCount > 0 ? `, ${remainingPendingCount} still pending` : ''}:\n- Approved: ${approvedSummary}\n- Errors: ${errorSummary}`
          : `Approved all ${approvedTools.length} pending tool(s): ${approvedSummary}${reason ? ` (Reason: ${reason})` : ''}.${agentModeNote}`;

      return this.createSuccessResult(
        {
          action: 'approve_all',
          success: errors.length === 0 && remainingPendingCount === 0,
          approvedCount: approvedTools.length,
          approvedTools,
          remainingPendingCount,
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

  private async rehydratePendingApproval(
    sessionId: string,
    toolExecutionId: string
  ): Promise<PendingApprovalEntry | null> {
    const toolUseFilePath = this.findPendingApprovalToolUseFile(sessionId, toolExecutionId);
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
      const request =
        parsed.request && typeof parsed.request === 'object'
          ? (parsed.request as Record<string, any>)
          : null;
      const response =
        parsed.response && typeof parsed.response === 'object'
          ? (parsed.response as Record<string, any>)
          : null;

      const responseStatus = typeof response?.status === 'string' ? response.status : null;
      const metadataStatus = typeof metadata?.status === 'string' ? metadata.status : null;
      const approvalStatus =
        typeof metadata?.approvalStatus === 'string' ? metadata.approvalStatus : null;
      const isStillPending =
        responseStatus === 'pending_approval' ||
        metadataStatus === 'pending' ||
        approvalStatus === 'pending';
      if (!isStillPending) {
        return null;
      }

      const agentId =
        typeof metadata?.agentId === 'string' && metadata.agentId.trim().length > 0
          ? metadata.agentId.trim()
          : null;
      const toolName =
        typeof request?.toolName === 'string' && request.toolName.trim().length > 0
          ? request.toolName.trim()
          : null;
      const requestedAt =
        typeof metadata?.requestedAt === 'string' && metadata.requestedAt.trim().length > 0
          ? metadata.requestedAt
          : null;
      if (!agentId || !toolName || !requestedAt) {
        return null;
      }

      const presentationSource =
        metadata?.presentation && typeof metadata.presentation === 'object'
          ? (metadata.presentation as Record<string, any>)
          : metadata;
      const entry: PendingApprovalEntry = {
        id: toolExecutionId,
        agentId,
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
        arguments:
          request?.arguments && typeof request.arguments === 'object'
            ? (request.arguments as Record<string, any>)
            : {},
        sessionId,
        sessionPath: path.dirname(path.dirname(toolUseFilePath)),
        requestedAt,
        status: 'pending',
        ...(typeof metadata?.message === 'string' ? { message: metadata.message } : {}),
        ...(typeof metadata?.approvalRequest === 'string'
          ? { approvalRequest: metadata.approvalRequest }
          : {}),
      };

      this.toolApprovalService.registerPendingApproval(entry);
      return entry;
    } catch {
      return null;
    }
  }

  private findPendingApprovalToolUseFile(
    sessionId: string,
    toolExecutionId: string
  ): string | null {
    const agentsRoot = path.join(PathManager.getUserDataPath(), 'agents');
    try {
      const agentIds = fs.readdirSync(agentsRoot);
      const matches: string[] = [];
      for (const agentId of agentIds) {
        const toolUseDir = path.join(agentsRoot, agentId, 'sessions', sessionId, 'tool-use');
        if (!fs.existsSync(toolUseDir)) {
          continue;
        }
        const files = fs
          .readdirSync(toolUseDir)
          .filter(
            fileName => fileName.endsWith('.json') && fileName.includes(`_${toolExecutionId}`)
          )
          .sort();
        for (const fileName of files) {
          matches.push(path.join(toolUseDir, fileName));
        }
      }
      return matches.length > 0 ? matches[matches.length - 1]! : null;
    } catch {
      return null;
    }
  }
}
