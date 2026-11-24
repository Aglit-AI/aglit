import { projectTaskAssignmentPresentation } from '@aglit-ai/runtime-api/node/conversations/task-assignment-presentation';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { container } from 'tsyringe';
import type { AglitToolRequestMeta } from '@aglit-ai/types';
import { CallToolResult, createToolPresentation } from '@aglit-ai/types';
import path from 'path';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { appendSessionTimelineEntry } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { emitEventToSession } from '../chat/chat-orchestrator-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { PausedToolService, PendingApprovalEntry } from '../../runtime/desktop-approvals';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import type { PersistedStreamSnapshot, RemoteAccessService, StreamSnapshotUpdates } from '../remote/remote-access-service';
import type { EmployeeNotifications } from './employee-notifications';
import { verboseLog, normalizeToolIdentifier, isRecord } from './employee-tool-support';


// Terminal stream context helpers (moved from stream-snapshot-service)
interface TerminalStreamContext {
  streamId: string;
  title: string;
  metadata: Record<string, unknown>;
}


const resolveTerminalStreamContext = (
  _sessionId: string,
  payloadData: any
): TerminalStreamContext | null => {
  if (!payloadData) return null;

  const rawMetadata =
    payloadData.metadata && typeof payloadData.metadata === 'object'
      ? { ...(payloadData.metadata as Record<string, unknown>) }
      : {};

  const metaRecord =
    payloadData._meta && typeof payloadData._meta === 'object'
      ? (payloadData._meta as Record<string, unknown>)
      : null;

  const resultRecord =
    payloadData.result && typeof payloadData.result === 'object'
      ? (payloadData.result as Record<string, unknown>)
      : null;

  const resultMetaRecord =
    resultRecord && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;

  const resultMetadataRecord =
    resultRecord && typeof resultRecord.metadata === 'object'
      ? (resultRecord.metadata as Record<string, unknown>)
      : null;

  const metadataSources: Record<string, unknown>[] = [rawMetadata];
  if (metaRecord) metadataSources.push(metaRecord);
  if (resultMetaRecord) metadataSources.push(resultMetaRecord);
  if (resultMetadataRecord) metadataSources.push(resultMetadataRecord);

  const toolName = typeof payloadData.toolName === 'string' ? payloadData.toolName : null;
  const normalizedToolName = (toolName ?? '').toLowerCase();
  const explicitTerminalId =
    typeof payloadData.terminalSessionId === 'string' ? payloadData.terminalSessionId.trim() : '';
  const metadataTerminalId =
    typeof rawMetadata.terminalSessionId === 'string'
      ? (rawMetadata.terminalSessionId as string).trim()
      : '';

  let terminalSessionId = explicitTerminalId || metadataTerminalId;

  const terminalRecords: Record<string, unknown>[] = [];
  const collectTerminalMetadata = (record: Record<string, unknown>) => {
    const candidate =
      record && typeof record.terminal === 'object'
        ? (record.terminal as Record<string, unknown>)
        : null;
    if (candidate) terminalRecords.push(candidate);

    const alternative =
      record && typeof record.terminalMetadata === 'object'
        ? (record.terminalMetadata as Record<string, unknown>)
        : null;
    if (alternative) terminalRecords.push(alternative);

    const candidateSessionId =
      typeof record.windowId === 'string' && record.windowId.trim().length > 0
        ? record.windowId.trim()
        : typeof record.terminalSessionId === 'string' && record.terminalSessionId.trim().length > 0
          ? record.terminalSessionId.trim()
          : typeof record.sessionId === 'string' && record.sessionId.trim().length > 0
            ? record.sessionId.trim()
            : undefined;
    if (candidateSessionId && !terminalSessionId) {
      terminalSessionId = candidateSessionId;
    }
  };

  metadataSources.forEach(source => collectTerminalMetadata(source));

  terminalRecords.forEach(record => {
    const candidateSessionId =
      typeof record.windowId === 'string' && record.windowId.trim().length > 0
        ? record.windowId.trim()
        : typeof record.terminalSessionId === 'string' && record.terminalSessionId.trim().length > 0
          ? record.terminalSessionId.trim()
          : typeof record.sessionId === 'string' && record.sessionId.trim().length > 0
            ? record.sessionId.trim()
            : undefined;
    if (candidateSessionId && !terminalSessionId) {
      terminalSessionId = candidateSessionId;
    }
  });

  const looksLikeTerminal =
    !!terminalSessionId ||
    terminalRecords.length > 0 ||
    normalizedToolName.includes('terminal') ||
    metadataSources.some(source => source.isTerminal === true || source.isTerminal === 'true');

  if (!looksLikeTerminal || !terminalSessionId || terminalSessionId.trim().length === 0) {
    return null;
  }

  const streamId = terminalSessionId.trim();

  const title =
    (typeof rawMetadata.terminalTitle === 'string' && rawMetadata.terminalTitle.trim()) ||
    (typeof rawMetadata.terminalProfileName === 'string' &&
      rawMetadata.terminalProfileName.trim()) ||
    (typeof rawMetadata.title === 'string' && rawMetadata.title.trim()) ||
    'Terminal';

  const metadata: Record<string, unknown> = {};

  const mergeMetadata = (source: Record<string, unknown>) => {
    Object.entries(source).forEach(([key, value]) => {
      if (key === 'terminal' && value && typeof value === 'object') {
        const existingTerminal =
          metadata.terminal && typeof metadata.terminal === 'object'
            ? (metadata.terminal as Record<string, unknown>)
            : {};
        metadata.terminal = { ...existingTerminal, ...(value as Record<string, unknown>) };
        return;
      }
      if (metadata[key] === undefined) {
        metadata[key] = value;
      }
    });
  };

  metadataSources.forEach(source => mergeMetadata(source));
  terminalRecords.forEach(record => mergeMetadata({ terminal: record }));

  metadata.streamSubtype = metadata.streamSubtype ?? 'terminal_log';
  if (terminalSessionId) {
    metadata.terminalSessionId = terminalSessionId;
  }
  metadata.terminalStreamId = streamId;
  metadata.isTerminalStream = true;
  if (typeof metadata.source !== 'string') metadata.source = 'terminal';
  if (typeof metadata.provider !== 'string') metadata.provider = 'terminal';

  return { streamId, title, metadata };
};


const extractTerminalText = (payloadData: any): string | null => {
  if (!payloadData) return null;

  if (typeof payloadData?.result === 'string') return payloadData.result;

  if (Array.isArray(payloadData?.result)) {
    return payloadData.result
      .map((item: any) => (item && typeof item.text === 'string' ? item.text : null))
      .filter(Boolean)
      .join('\n');
  }

  if (payloadData?.result && typeof payloadData.result === 'object') {
    const raw = payloadData.result as Record<string, any>;
    if (Array.isArray(raw.content)) {
      return raw.content
        .map((item: any) => (item && typeof item.text === 'string' ? item.text : null))
        .filter(Boolean)
        .join('\n');
    }
    if (typeof raw.output === 'string') return raw.output;
    if (typeof raw.stdout === 'string') return raw.stdout;
  }

  if (typeof payloadData?.error === 'string') return payloadData.error;

  return null;
};

interface EmployeeToolHistoryPorts {
  notifyEmailRelayPendingApproval: EmployeeNotifications['notifyEmailRelayPendingApproval'];
  remoteAccessService: RemoteAccessService | undefined;
  storageManager: FileStorageManager;
  toolApprovalService: PausedToolService;
}

/** Records native and managed tool history and updates live stream snapshots. */
export class EmployeeToolHistory {

  constructor(private readonly ports: EmployeeToolHistoryPorts) {}

  liveStreamControllerService: LiveStreamControllerService | null = null;


  /** Internal provider result observer: records what already executed, never executes a tool. */
  async recordProviderNativeToolResult(params: {
    employeeId: string;
    sessionId: string;
    sessionPath: string;
    executionId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    result: CallToolResult;
    metadata: Record<string, unknown>;
  }): Promise<void> {
    const executionId = `codex-native-${crypto.createHash('sha256')
      .update(`${params.sessionId}:${params.executionId}`).digest('hex')}`;
    const presentation = createToolPresentation({
      toolName: params.toolName,
      resolvedToolId: params.metadata.resolvedToolId ?? params.toolName,
      displayName: params.metadata.displayName,
      actionLabel: params.metadata.actionLabel,
      appIcon: params.metadata.appIcon,
      appId: params.metadata.appId,
      previewKind: params.metadata.previewKind,
      nativeToolName: params.metadata.nativeToolName,
    });
    const metadata = { ...params.metadata, ...presentation, presentation };
    await this.logToolExecution(params.employeeId, params.toolName, params.arguments,
      params.result, params.sessionPath, {
        toolExecutionId: executionId,
        displayName: presentation.displayName,
        metadata,
        throwOnError: true,
      });
    emitEventToSession(params.sessionId, {
      type: 'tool_complete', provider: 'codex', data: {
        id: executionId, toolName: params.toolName,
        arguments: params.arguments, result: params.result,
        timestamp: new Date().toISOString(), metadata, presentation,
      },
    }, params.employeeId);
  }


  /**
   * Log tool execution to filesystem for session history reconstruction
   */
  async syncRemoteSnapshotsAfterTool(
    employeeId: string,
    sessionId: string | undefined,
    toolName: string,
    result: CallToolResult | null | undefined
  ): Promise<void> {
    if (!sessionId || !result) {
      return;
    }

    const remoteAccess = this.ports.remoteAccessService;
    if (!remoteAccess || typeof remoteAccess.updateStreamSnapshots !== 'function') {
      return;
    }

    try {
      const payloadData = {
        toolName,
        result,
        _meta: (result as any)?._meta,
        metadata: (result as any)?.metadata,
      };

      const context = resolveTerminalStreamContext(sessionId, payloadData);
      if (!context) {
        return;
      }

      const textOutput = extractTerminalText(payloadData);
      const deriveTerminalMessage = (raw: string | null | undefined): string => {
        if (!raw || typeof raw !== 'string') {
          return 'Terminal stream active';
        }

        const stripAnsi = (value: string): string =>
          value
            .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
            .replace(/\u001b\][^\u0007]*\u0007/g, '')
            .replace(/\u001b\][^\u001b]*\u001b\\/g, '')
            .replace(/\u001b[=<>]/g, '')
            .replace(/\u001b[@-Z\\-_]/g, '')
            .replace(/[\u0007\u0000]/g, '');

        const extractCodeBlock = (source: string, heading: RegExp): string | null => {
          const headingMatch = heading.exec(source);
          if (!headingMatch) {
            return null;
          }
          const afterHeading = source.slice(headingMatch.index + headingMatch[0].length);
          const codeMatch = afterHeading.match(/```([\s\S]*?)```/);
          if (!codeMatch) {
            return null;
          }
          return stripAnsi(codeMatch[1]).trim();
        };

        const currentBuffer = extractCodeBlock(
          raw,
          /\*\*Current Terminal Buffer(?: \(tail\))?\*\*\s*/i
        );
        if (currentBuffer && currentBuffer.length > 0) {
          return currentBuffer;
        }

        const outputBlock = extractCodeBlock(raw, /\*\*Output\*\*\s*/i);
        if (outputBlock && outputBlock.length > 0) {
          return outputBlock;
        }

        const sanitized = stripAnsi(raw).trim();
        return sanitized.length > 0 ? sanitized : 'Terminal stream active';
      };

      const message = deriveTerminalMessage(textOutput);

      const metadata =
        context.metadata && Object.keys(context.metadata).length > 0
          ? (context.metadata as Record<string, any>)
          : null;

      const now = Date.now();

      // Write terminal message to asset file
      let terminalPath: string | undefined;
      if (message && message.length > 0) {
        try {
          const backlogFilename = `${context.streamId}.ansi`;
          const backlogFullPath = this.ports.storageManager.getFullFilePath(
            ['sessions', sessionId, 'terminal-assets', backlogFilename],
            { ensureParent: true }
          );
          const fsSync = require('fs');
          fsSync.writeFileSync(backlogFullPath, message, 'utf-8');
          terminalPath = `/session-assets/sessions/${sessionId}/terminal-assets/${backlogFilename}`;
        } catch (writeError) {
          console.warn(
            '⚠️ [EmployeeManagementService] Failed to write terminal asset file:',
            writeError instanceof Error ? writeError.message : writeError
          );
        }
      }

      const snapshot: PersistedStreamSnapshot = {
        streamId: context.streamId,
        sessionId,
        employeeId,
        appId: 'terminal',
        appName: 'Terminal',
        windowId: context.streamId,
        windowName: context.title ?? 'Terminal',
        timestamp: now,
        updatedAt: now,
        frames: terminalPath
          ? [
              {
                type: 'terminal' as const,
                path: terminalPath,
                format: 'ansi' as const,
                timestamp: now,
              },
            ]
          : undefined,
      };

      const updates: StreamSnapshotUpdates = {
        sessionId,
        terminalSnapshots: {
          [context.streamId]: snapshot,
        },
      };

      await remoteAccess.updateStreamSnapshots(employeeId, updates);
    } catch (error) {
      console.warn(
        '⚠️ [EmployeeManagementService] Failed to sync remote snapshots for tool result:',
        error instanceof Error ? error.message : error
      );
    }
  }


  private async rememberToolExecutionId(sessionPath: string, toolExecutionId: string): Promise<void> {
    await this.ports.storageManager.taskRuntime('tool-execution.record', { sessionPath, toolExecutionId });
  }

  private async recordToolUsage(
    employeeId: string, sessionPath: string, executionId: string,
    kind: 'toolCall' | 'toolFailure' | 'approvalRequested' | 'approvalApproved' | 'approvalRejected',
    call?: { toolName: string; args: any }
  ): Promise<void> {
    try {
      await this.ports.storageManager.taskRuntime('session.lifecycle.toolUsage', {
        employeeId, sessionId: path.basename(sessionPath), executionId, kind,
        ...(call ? { tool: call.toolName, action: typeof call.args?.action === 'string' ? call.args.action : undefined } : {}),
      });
    } catch (error) {
      console.warn('[EmployeeManagementService] Failed to record tool usage:', error);
    }
  }

  async logToolExecutionStart(
    employeeId: string, toolName: string, args: any, sessionPath: string,
    options: { toolExecutionId: string; timestamp: string; displayName?: string; metadata?: Record<string, unknown> }
  ): Promise<void> {
    if (!sessionPath || sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/')) return;
    await this.rememberToolExecutionId(sessionPath, options.toolExecutionId);
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool', tool_name: toolName, tool_use_id: options.toolExecutionId,
      content: 'PENDING_EXECUTION', arguments: args,
      is_error: false, timestamp: options.timestamp,
      metadata: { provider: 'mcp', employeeId, ...options.metadata,
        displayName: options.displayName, isExecuting: true },
    });
    await this.recordToolUsage(employeeId, sessionPath, options.toolExecutionId, 'toolCall', { toolName, args });
  }


  async logToolExecution(
    employeeId: string, toolName: string, args: any, result: any, sessionPath: string,
    options?: { toolExecutionId?: string; approvalStatus?: 'approved' | 'rejected'; message?: string;
      displayName?: string; metadata?: Record<string, unknown>; throwOnError?: boolean }
  ): Promise<void> {
    try {
      if (!sessionPath || sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/')) return;
      const toolUseId = options?.toolExecutionId ?? crypto.randomUUID();
      await this.rememberToolExecutionId(sessionPath, toolUseId);
      const response = result ?? null;
      const responseMeta = response?._meta;
      const pendingInteraction = this.ports.toolApprovalService.getPendingApproval(toolUseId);
      const pending = pendingInteraction?.status === 'pending' && pendingInteraction.employeeId === employeeId &&
        pendingInteraction.sessionId === path.basename(sessionPath);
      const parentSessionId = path.basename(sessionPath);
      const childSessionId = toolName === 'p1_chat' && args?.action === 'send_message' &&
        typeof responseMeta?.sessionId === 'string' ? responseMeta.sessionId : null;
      const childEmployeeId = typeof responseMeta?.employeeId === 'string' ? responseMeta.employeeId : null;
      const childChat = childSessionId && childEmployeeId && childSessionId !== parentSessionId
        ? { childSessionId, childEmployeeId, parentSessionId, parentEmployeeId: employeeId, parentToolExecutionId: toolUseId } : null;
      const completedAt = new Date().toISOString();
      appendSessionTimelineEntry(sessionPath, {
        role: 'tool', tool_name: toolName, tool_use_id: toolUseId,
        content: response, arguments: args,
        is_error: response?.isError === true, timestamp: completedAt,
        metadata: { provider: 'mcp', employeeId, ...options?.metadata,
          toolUseFilePath: null, toolUseFileName: null,
          ...(childChat ? { ...childChat, spawnedSubsession: childChat } : {}),
          ...projectTaskAssignmentPresentation(responseMeta),
          ...(responseMeta?.waitingForUserResolved === true ? { waitingForUserResolved: true } : {}),
          ...(responseMeta?.result?.audioPath || response?.audioPath
            ? { audioPath: responseMeta?.result?.audioPath || response.audioPath } : {}),
          ...(options?.approvalStatus ? { approvalStatus: options.approvalStatus } : {}),
          ...(options?.message ? { message: options.message } : {}),
          ...(options?.displayName ? { displayName: options.displayName } : {}),
          ...(pending ? { approvalStatus: 'pending', requiresApproval: true } : {}),
          status: pending ? 'pending_approval' : response?.isError === true ? 'failed' :
            options?.approvalStatus === 'rejected' ? 'rejected' : 'completed',
          ...(!pending ? { completedAt } : {}),
          isExecuting: false,
        },
      });
      await this.recordToolUsage(employeeId, sessionPath, toolUseId,
        !pending && options?.approvalStatus !== 'rejected' && response?.isError === true ? 'toolFailure' : 'toolCall',
        { toolName, args });
    } catch (error) {
      console.warn('[EmployeeManagementService] Failed to project tool result:', error);
      if (options?.throwOnError) throw error;
    }
  }


  async logApprovedToolExecutionStart(
    employeeId: string,
    entry: PendingApprovalEntry
  ): Promise<void> {
    let sessionPath = entry.sessionPath ?? null;
    if (!sessionPath && entry.sessionId) {
      try {
        sessionPath = resolveSessionPath(this.ports.storageManager, { sessionId: entry.sessionId });
      } catch {
        sessionPath = null;
      }
    }
    if (!sessionPath || sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/')) {
      return;
    }

    const resolvedAt = new Date().toISOString();
    try {
      const resolvedToolId = entry.presentation.resolvedToolId || entry.toolName;
      await this.rememberToolExecutionId(sessionPath, entry.id);
      appendSessionTimelineEntry(sessionPath, {
        role: 'tool',
        tool_name: resolvedToolId,
        tool_use_id: entry.id,
        content: 'PENDING_EXECUTION',
        arguments: entry.arguments,
        is_error: false,
        timestamp: resolvedAt,
        metadata: {
          provider: 'mcp',
          employeeId,
          approvalStatus: 'approved',
          isExecuting: true,
          displayName: entry.presentation.displayName,
          resolvedToolId,
        },
      });
      if (!entry.userInputRequest) await this.recordToolUsage(employeeId, sessionPath, entry.id, 'approvalApproved');
    } catch (error) {
      console.warn('⚠️ [EmployeeManagementService] Failed to append approved tool start:', error);
    }
  }


  async logPendingApproval(
    employeeId: string,
    toolName: string,
    args: any,
    pendingEntry: PendingApprovalEntry,
    sessionPath: string
  ): Promise<void> {
    const sessionId = pendingEntry.sessionId ?? null;
    try {
      if (!sessionPath) {
        throw new Error('Cannot persist tool approval without a durable session path.');
      }

      // Preserve hidden-session logging policy, but never publish an approval whose
      // original execution is deliberately omitted from durable storage.
      if (sessionPath.endsWith('/hidden') || sessionPath.includes('/hidden/')) {
        throw new Error('Cannot request durable tool approval in a hidden session.');
      }

      const toolLogEntry = {
        role: 'tool',
        tool_name: toolName,
        tool_use_id: pendingEntry.id,
        content: 'PENDING_APPROVAL',
        arguments: args,
        is_error: false,
        timestamp: pendingEntry.requestedAt,
        metadata: {
          provider: 'mcp',
          employeeId,
          mode: 'one-shot',
          approvalStatus: pendingEntry.status,
          ...(typeof pendingEntry.riskScore === 'number'
            ? { riskScore: pendingEntry.riskScore }
            : {}),
          ...(pendingEntry.presentation.displayName
            ? {
                displayName: pendingEntry.presentation.displayName,
              }
            : {}),
          ...(pendingEntry.presentation.resolvedToolId
            ? { resolvedToolId: pendingEntry.presentation.resolvedToolId }
            : {}),
          ...(pendingEntry.presentation.actionLabel
            ? { actionLabel: pendingEntry.presentation.actionLabel }
            : {}),
          ...(pendingEntry.presentation.appIcon
            ? { appIcon: pendingEntry.presentation.appIcon }
            : {}),
          ...(pendingEntry.previewPayload
            ? { previewPayload: pendingEntry.previewPayload }
            : isRecord(pendingEntry.preview)
              ? { previewPayload: pendingEntry.preview }
              : {}),
        },
      };

      await this.rememberToolExecutionId(sessionPath, pendingEntry.id);
      appendSessionTimelineEntry(sessionPath, toolLogEntry);
      if (!pendingEntry.userInputRequest) {
        await this.recordToolUsage(employeeId, sessionPath, pendingEntry.id, 'approvalRequested');
      }

      const toolUseDir = path.join(sessionPath, 'tool-use');
      // Use async mkdir - creates if needed, no-op if exists
      await fs.promises.mkdir(toolUseDir, { recursive: true });

      const timestamp = pendingEntry.requestedAt.replace(/:/g, '-').replace(/\./g, '-');
      const toolFileName = `${timestamp}_${pendingEntry.id}.json`;
      const toolFilePath = path.join(toolUseDir, toolFileName);

      const toolFileData = {
        request: {
          toolName,
          arguments: args,
        },
        response: {
          status: 'pending_approval',
          approvalRequired: true,
        },
        isError: false,
        approvalRequired: true,
        metadata: pendingEntry,
      };

      await writeSessionConfigFile(toolFilePath, toolFileData as Record<string, unknown>);
      await this.ports.notifyEmailRelayPendingApproval(pendingEntry);
      verboseLog(
        `📝 [EmployeeManagementService] Logged pending approval to tool-use: ${toolFileName}`
      );

      // Approval UI state is emitted through tool_* events only.
    } catch (error) {
      console.warn('⚠️ [EmployeeManagementService] Failed to log pending approval:', error);
      throw error;
    }
  }


  async logToolRejection(
    employeeId: string,
    toolName: string,
    args: any,
    rejection: {
      toolExecutionId: string;
      rejectedAt: string;
      requestedAt: string;
      reason?: string;
      displayName?: string;
      resolvedToolId?: string | null;
      rejectionSource?: import('../../runtime/desktop-approvals').PendingApprovalEntry['rejectionSource'];
      hideReasonFromConversation?: boolean;
    },
    sessionPath: string
  ): Promise<void> {
    try {
      if (!sessionPath) return;

      const rejectionReason = rejection.reason?.trim();
      if (rejectionReason && !rejection.hideReasonFromConversation) {
        const userMessage = {
          role: 'user',
          content: rejectionReason,
          timestamp: rejection.rejectedAt,
          metadata: {
            source: rejection.rejectionSource?.kind === 'agent'
              ? 'agent_tool_withdrawal' : 'tool_rejection_reason',
            ...(rejection.rejectionSource?.kind === 'agent'
              ? { author: rejection.rejectionSource } : {}),
            toolExecutionId: rejection.toolExecutionId,
            toolName,
              },
          };
        appendSessionTimelineEntry(sessionPath, userMessage);
      }

      await this.rememberToolExecutionId(sessionPath, rejection.toolExecutionId);
      appendSessionTimelineEntry(sessionPath, {
        role: 'tool', tool_name: toolName, tool_use_id: rejection.toolExecutionId,
        content: { isError: true, content: [{ type: 'text', text: rejectionReason || 'User rejected the request.' }] },
        arguments: args, is_error: true, timestamp: rejection.rejectedAt,
        metadata: { employeeId, displayName: rejection.displayName, resolvedToolId: rejection.resolvedToolId,
          ...(rejection.rejectionSource ? { rejectionSource: rejection.rejectionSource } : {}),
          approvalStatus: 'rejected', isExecuting: false },
      });
      if (!rejection.rejectionSource) {
        await this.recordToolUsage(employeeId, sessionPath, rejection.toolExecutionId, 'approvalRejected');
      }
    } catch (error) {
      console.warn('⚠️ [EmployeeManagementService] Failed to log tool rejection:', error);
    }
  }


  shouldHideToolExecutionFromConversation(
    _meta: AglitToolRequestMeta,
    toolName?: string,
    toolArgs?: Record<string, any> | null,
    _sessionPath?: string
  ): boolean {
    const action = typeof toolArgs?.action === 'string' ? toolArgs.action.trim() : '';
    const isUserFacingTerminalAction =
      toolName === 'p1_system' &&
      (action === 'request_clarification' || action === 'respond_to_user' || action === 'speak');
    if (isUserFacingTerminalAction) {
      return false;
    }


    if (toolName === 'p1_system' && action === 'view_action_input_schema') {
      return true;
    }
    if (toolName === 'p1_system' && action === 'view_tool_result') {
      return true;
    }
    if (toolName === 'p1_custom' && (action === 'describe' || action === 'get_schema')) {
      return true;
    }
    return false;
  }



  getLiveStreamController(): LiveStreamControllerService | null {
    if (this.liveStreamControllerService) {
      return this.liveStreamControllerService;
    }
    try {
      this.liveStreamControllerService = container.isRegistered('LiveStreamControllerService')
        ? container.resolve<LiveStreamControllerService>('LiveStreamControllerService')
        : container.resolve(LiveStreamControllerService);
      return this.liveStreamControllerService;
    } catch (error) {
      console.warn(
        '⚠️ [EmployeeManagementService] Unable to resolve LiveStreamControllerService:',
        error instanceof Error ? error.message : error
      );
      this.liveStreamControllerService = null;
      return null;
    }
  }


  normalizeToolAnnotationReason(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }


  async annotateLiveStreamToolStart(params: {
    employeeId: string;
    sessionId?: string;
    toolName: string;
    resolvedToolId?: string;
    args: Record<string, any>;
    toolExecutionId: string;
    toolDisplayName: string;
    baseMetadata: Record<string, unknown>;
  }): Promise<void> {
    const { employeeId, sessionId, toolName, resolvedToolId, args, toolExecutionId } = params;
    if (!employeeId || !sessionId) {
      return;
    }

    const liveStreamController = this.getLiveStreamController();
    if (!liveStreamController) {
      return;
    }

    const streamIdentity = await this.resolvePendingApprovalStreamIdentity({
      employeeId,
      sessionId,
      toolName,
      resolvedToolId,
      args,
    });
    const streamId =
      typeof streamIdentity.streamId === 'string' && streamIdentity.streamId.trim().length > 0
        ? streamIdentity.streamId.trim()
        : null;
    if (!streamId) {
      return;
    }

    const action =
      typeof args?.action === 'string' && args.action.trim().length > 0
        ? args.action.trim()
        : 'invoke';
    const toolReason =
      this.normalizeToolAnnotationReason(args?.toolReason) ??
      this.normalizeToolAnnotationReason(args?.reason) ??
      this.normalizeToolAnnotationReason(args?.x_aglit_ai_tool_reason) ??
      this.normalizeToolAnnotationReason(
        (args?.metadata as Record<string, unknown> | undefined)?.toolReason
      ) ??
      this.normalizeToolAnnotationReason(
        (args?._meta as Record<string, unknown> | undefined)?.toolReason
      );

    const metadata: Record<string, unknown> = {
      ...params.baseMetadata,
      action,
      toolId: toolName,
      toolName,
      displayName: params.toolDisplayName,
      executionId: toolExecutionId,
      streamId,
      ...(toolReason ? { toolReason } : {}),
      ...(streamIdentity.appId ? { appId: streamIdentity.appId } : {}),
      ...(streamIdentity.windowId ? { windowId: streamIdentity.windowId } : {}),
      ...(streamIdentity.tabId ? { tabId: streamIdentity.tabId } : {}),
    };

    try {
      await liveStreamController.annotateStreamAction({
        employeeId,
        sessionId,
        streamId,
        streamType: 'app',
        toolResult: {
          content: [],
          _meta: metadata,
          metadata,
        },
      });
    } catch (error) {
      console.warn(
        '⚠️ [EmployeeManagementService] Failed to annotate live stream at tool_start:',
        error instanceof Error ? error.message : error
      );
    }
  }


  async resolvePendingApprovalStreamIdentity(params: {
    employeeId: string;
    sessionId?: string;
    toolName?: string;
    resolvedToolId?: string;
    args: Record<string, any>;
  }): Promise<Partial<PendingApprovalEntry>> {
    const { employeeId, sessionId, toolName, resolvedToolId } = params;
    const args = params.args ?? {};
    const identity: Partial<PendingApprovalEntry> = {};

    const metadataSources: Array<Record<string, any> | null | undefined> = [
      args?.metadata,
      args?._meta,
      (args.result as Record<string, any> | undefined)?.metadata,
      (args.result as Record<string, any> | undefined)?._meta,
    ];

    const liveStreamController = this.getLiveStreamController();
    const hints =
      liveStreamController?.deriveStreamIdentityHintsFromMetadata(args, metadataSources) ?? {};

    const coerceIdentifier = (value?: string | number | null) => {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
      }
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
      return undefined;
    };

    const streamIdHint = coerceIdentifier(hints.streamId ?? undefined);
    if (streamIdHint) {
      identity.streamId = streamIdHint;
    }
    const windowIdHint = coerceIdentifier(hints.windowId ?? undefined);
    if (windowIdHint) {
      identity.windowId = windowIdHint;
    }
    const tabIdHint = coerceIdentifier(hints.tabId ?? undefined);
    if (tabIdHint) {
      identity.tabId = tabIdHint;
    }
    if (hints.appId) {
      identity.appId = hints.appId;
    }
    if (hints.windowName) {
      identity.windowName = hints.windowName;
    }
    if (typeof hints.tabName === 'string' && hints.tabName.trim().length > 0) {
      identity.tabName = hints.tabName.trim();
    }

    if (typeof args.appName === 'string' && args.appName.trim().length > 0) {
      identity.appName = args.appName.trim();
    }

    if (!employeeId || !sessionId || !liveStreamController) {
      return identity;
    }

    const normalizedToolId = this.normalizeToolIdentifier(resolvedToolId ?? toolName);
    const matchedStream = await liveStreamController.findStreamForToolContext({
      employeeId,
      sessionId,
      normalizedToolId,
      hints,
    });

    if (!matchedStream) {
      return identity;
    }

    return {
      streamId: matchedStream.streamId,
      appId: matchedStream.appId ?? identity.appId,
      appName: matchedStream.appName ?? identity.appName,
      windowId: matchedStream.windowId ?? identity.windowId,
      tabId: matchedStream.tabId ?? identity.tabId,
      tabName: matchedStream.tabName ?? identity.tabName,
      windowName: matchedStream.windowName ?? identity.windowName,
    };
  }


  normalizeToolIdentifier(value?: string): string {
    if (!value || typeof value !== 'string') {
      return '';
    }
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) {
      return '';
    }
    const segments = trimmed.split('__').filter(Boolean);
    return segments.length > 0 ? segments[segments.length - 1] : trimmed;
  }
}
