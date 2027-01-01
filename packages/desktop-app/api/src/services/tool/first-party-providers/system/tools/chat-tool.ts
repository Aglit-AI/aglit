import { agentChatPolicy, type AgentChatPolicy } from '../../../../task/agent-chat-policy';
import { getLocalSdkAuthorizationHeaders } from '../../../../sdk/local-sdk-authorization';
import { listPendingRequests } from './pending-requests-tool';
import { NATIVE_MAILBOX_CONTINUATION_PROMPT } from '../../../../chat/native-mailbox-continuation';
import {
  withMessageSenderContext,
  hasUnresolvedSessionTodos,
} from '../../../../chat/message-sender-context';
import { resolveAuthenticatedMessageAuthor, resolveLocalSdkMessageAuthor } from '../../../../chat/authenticated-message-author';
import { containsReservedAttribution } from '@aglit-ai/runtime-api/provider/prompt';
import {
  getEmployeeReportAuthor,
  getEmployeeReportScope,
  isAcceptedEmployeeReport,
  isEmployeeReportContext,
  shouldWakeForEmployeeReport,
} from '../../../../chat/employee-report-context';
import * as fs from 'fs';
import * as path from 'path';
import { WebSocket } from 'ws';
import { waitForVoiceAudioCompletion } from '../../../../voice/voice-audio-completion';

import {
  AgentConfig,
  isMessageAuthor,
  CallToolResult,
  normalizeProviderInput,
  isProviderDefaultModelSelection,
  normalizeProviderReasoningEffort,
  P1ChatInput,
  Provider,
  ProviderModelSettings,
  ProviderReasoningEffort,
} from '@aglit-ai/types';
import {
  hasSessionTimelineEntries,
  readRecentSessionTimelineEntries,
  readRecentSessionTimelineEntriesAsync,
  subscribeToSessionTimelineChanges,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { resolveAgentProviderSettings } from '../../../../agent/agent-provider-settings';
import { isStagedHandoffSession } from '../../../../devices/staged-handoff-session';
import { TaskEmailRelayService } from '../../../../task/task-email-relay-service';
import { clearSessionTerminalState } from '../../../../../runtime/desktop-conversation-lifecycle';
import { randomUUID } from 'crypto';
import { hasProviderSessionLaunchClaim } from '../../../../provider/provider-session-launch-claim';
import { getFollowUpDispatcher } from '../../../../chat/follow-up-dispatch-runtime';
import { resolveChatTaskInput } from '../../../../chat/chat-task-target';
import { saveFirstInput, appendFirstInput } from '../../../../chat/task-first-input';
import { resolveTaskChatTarget } from '../../../../task/task-chat-target';
import { TaskTool } from './task-tool';
import { TaskWebhookService } from '../../../../task/task-webhook-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';

// Extract variant types from discriminated union
import { installSessionHints, parseSessionHints } from '../../../session-hints';

type SendMessageInput = Extract<P1ChatInput, { action: 'send_message' }>;
type SendMessageTextInput = Extract<P1ChatInput, { action: 'send_message'; message: string }>;
type SendMessageAudioInput = Extract<P1ChatInput, { action: 'send_message'; audio_path: string }>;
type QueueMessageInput = Extract<P1ChatInput, { action: 'queue_message' }>;
type ViewInput = Extract<P1ChatInput, { action: 'view' }>;
type SetAgentModeInput = Extract<P1ChatInput, { action: 'set_agent_mode' }>;
type SetVoiceModeInput = Extract<P1ChatInput, { action: 'set_voice_mode' }>;
type SetProviderSettingsInput = Extract<P1ChatInput, { action: 'set_provider_settings' }>;

type ChatHistoryInput = Extract<
  P1ChatInput,
  {
    action:
      | 'list'
      | 'get'
      | 'search'
      | 'rename'
      | 'add_participant'
      | 'remove_participant'
      | 'delete'
      | 'delete_all'
      | 'refresh'
      | 'errors';
  }
>;
type SetAgentModeArgs = SetAgentModeInput;
type FinalMessagePartial = { type: string; text?: string; timestamp: string };
type AwaitFinalizedMessageResult = {
  finalMessage?: string;
  lastAssistantMessage?: string;
  finalMessageSource?: string;
  partials: FinalMessagePartial[];
  timedOut: boolean;
  dispatchTimelineBaseline: DispatchTimelineBaseline;
};
type DispatchTimelineBaseline = {
  sequence: number;
  capturedAtMs: number;
};
type ChatCompletionMode = 'queued' | 'response' | 'finalized';
const AWAIT_FINAL_MESSAGE_TIMEOUT_TEXT = 'Timed out waiting for final response.';
// Timeline writes in this process resolve immediately through the change subscription; this
// slow re-read only covers a final message committed by another runtime generation.
const FINAL_MESSAGE_TIMELINE_POLL_INTERVAL_MS = 15_000;
const FINAL_MESSAGE_TIMELINE_FORCED_READ_INTERVAL_MS = 10_000;

const normalizeEmailRelayFallbackText = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ');

const isLikelyProgressOnlyEmailRelayText = (value: string): boolean => {
  const normalized = normalizeEmailRelayFallbackText(value);
  if (!normalized) {
    return false;
  }

  const startsLikeProgress =
    /^(sure|ok|okay|got it|absolutely|sounds good|happy to|on it)[,!. ]+\b/.test(normalized) ||
    /^(i'll|i will|i'm going to|i am going to|let me|working on)\b/.test(normalized);
  const promisesFutureWork = /\b(i'll|i will|i'm going to|i am going to|let me|working on)\b/.test(
    normalized
  );
  const promisesFutureProof =
    /\b(send|share|return|provide|attach)\b.{0,100}\b(proof|screenshot|result|results|output)\b/.test(
      normalized
    );
  const waitsForCompletion =
    /\b(when|once|after)\b.{0,80}\b(done|finished|complete|completed|ready)\b/.test(normalized);

  return startsLikeProgress && (promisesFutureProof || waitsForCompletion || promisesFutureWork);
};

const isRawStatusErrorEmailRelayText = (value: string): boolean => {
  const normalized = normalizeEmailRelayFallbackText(value);
  if (!normalized) {
    return false;
  }
  return (
    /\b(status code|http status)\s*:?\s*(4\d\d|5\d\d)\b/.test(normalized) ||
    /\b(request|response|fetch|load|api|server)\b.{0,80}\b(status|error)\b.{0,40}\b(4\d\d|5\d\d)\b/.test(
      normalized
    ) ||
    /\b(401|400|403|404|429|500|502|503|504|530)\b.{0,80}\b(error|failed|failure|unauthorized|forbidden|bad gateway|unavailable)\b/.test(
      normalized
    )
  );
};

const normalizeExplicitToolIds = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }

  const normalized = Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim())
        .filter(item => item.length > 0)
    )
  );

  return normalized.length > 0 ? normalized : null;
};

const normalizeCompletionMode = (value: unknown): ChatCompletionMode | null => {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === 'queued' || normalized === 'response' || normalized === 'finalized') {
    return normalized;
  }

  return null;
};

const normalizeReasoningEffortInput = (value: unknown): ProviderReasoningEffort | null =>
  typeof value === 'string' ? normalizeProviderReasoningEffort(value) : null;

// All valid actions handled by ChatTool
// Note: get_config, update_config, publish, unpublish are routed at SystemToolsProvider level
type ChatAction =
  | 'list_pending_requests'
  | 'send_message'
  | 'queue_message'
  | 'view'
  | 'list'
  | 'get'
  | 'search'
  | 'rename'
  | 'add_participant'
  | 'remove_participant'
  | 'delete'
  | 'delete_all'
  | 'refresh'
  | 'errors'
  | 'set_agent_mode'
  | 'set_voice_mode'
  | 'set_type'
  | 'set_provider_settings';

// History actions delegated to ChatHistoryTool
type HistoryAction =
  | 'list'
  | 'get'
  | 'search'
  | 'rename'
  | 'add_participant'
  | 'remove_participant'
  | 'delete'
  | 'delete_all'
  | 'refresh'
  | 'errors';

const VALID_CHAT_ACTIONS: readonly ChatAction[] = [
  'list_pending_requests',
  'send_message',
  'queue_message',
  'view',
  'list',
  'get',
  'search',
  'rename',
  'add_participant',
  'remove_participant',
  'delete',
  'delete_all',
  'refresh',
  'errors',
  'set_agent_mode',
  'set_voice_mode',
  'set_type',
  'set_provider_settings',
] as const;

const normalizeChatAction = (action: unknown): ChatAction | null => {
  if (typeof action !== 'string') return null;
  const normalized = action.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'send') return 'send_message';
  return VALID_CHAT_ACTIONS.includes(normalized as ChatAction) ? (normalized as ChatAction) : null;
};

import { container } from 'tsyringe';
import { ChatHistoryTool } from './chat-history-tool';
import { EmployeeManagementService } from '../../../../agent/employee-management-service';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';
import { getTaskContinuationAuthor } from '../../../../chat/task-continuation-author';
import { resolveMessageOrigin } from '../../../../chat/message-origin-runtime';
import { buildTaskMessagePresentation, buildTaskMessageReceipt } from '@aglit-ai/runtime-api/node/conversations/task-message-presentation';
import { getScheduledTaskOrigin } from '../../../../chat/scheduled-task-dispatch';
import { RemoteAccessService } from '../../../../remote/remote-access-service';
import {
  ChatOrchestratorService,
  clearClarificationFlag,
  clearFinalizedFlag,
  emitEventToSession,
  readCodexNativeSessionId,
  getActiveProviderInvocations,
  hasProviderInvocationOwnerForSession,
  describeProviderOwnerForSession,
  clearUserCancelledFlag,
  wasSessionUserCancelled,
  isSessionActive,
  invokeSession,
  isRequestFromOutsideSession,
  releaseProviderInvocationsForSession,
  markSessionAsFinalized,
  subscribeToGlobalSessionEvents,
  unsubscribeFromGlobalSessionEvents,
  setSessionAutoApproveTools,
} from '../../../../chat/chat-orchestrator-service';
import { classifyFollowUpDelivery } from '../../../../chat/follow-up-delivery';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { AttachmentArg, ChatInvocationTool, ProcessedAttachment } from './chat-tool-base';
import { inferMimeTypeFromPath, normalizeInputPath } from '../../file/file-tool-service';
import {
  readSessionConfig,
  updateSessionAgentMode,
  updateSessionPrewarmState,
  updateSessionProviderSettings,
  updateSessionVoiceMode,
} from '../../../../chat/chat-history-service';
import { patchSessionConfigFile, writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { SystemSettingsService } from '../../../../system-settings-service';
import {
  discoverExplicitModelRoute,
  getModelProxyAvailabilityHint,
  hasUserModelConnectionBroker,
  prepareSelectedUserModelConnection,
  resolveUserModelConnection,
} from '../../../../provider/model-connection-broker';
import { AGLIT_ACCOUNT_POOL_CONNECTION_ID } from '../../../../provider/aglit-account-pool-connection';
import { writeWavFile } from '../../../../voice/voice-stt-service';
import { PathManager } from '../../../../../utils/path-manager';
import {
  resolveAglitWorkspaceRoot,
  resolveProviderWorkingDirectory,
} from '../../../../../utils/workspace-root';
import {
  openChatSessionDeepLink,
  parseSessionFocusFlag,
} from '../../../../../utils/chat-session-focus';
import { loadConversationHistory, formatConversationHistory, type ChatHistoryEntry } from './chat-history-service';
import { hydrateNativeConversation, resolveNativeSessionHistory } from '../../../../provider/codex-session-history';
import {
  resolveVoiceAndLanguage,
  synthesizeCartesiaToFile,
} from '../../../../voice/cartesia-speech-service';
import { ChatHistoryService } from '../../../../chat/chat-history-service';
import { type ChatSessionTaskMetadata, TaskService } from '../../../../task/task-service';
import { readSessionUserTurnTimestamps } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { runIdempotentQueuedChatMessage } from './chat-queue-idempotency';
import { shouldReleaseManualStopForFollowUp } from './chat-inactive-resume-policy';
import { COMPLETION_REVIEWER_AUTHOR } from '../../../../chat/message-author';

const getTaskDispatchOriginMetadata = (
  context?: ToolExecutionContext
): Record<string, unknown> => {
  // A manager's delegated request is a visible conversation message, even though
  // the employee provider is launched by the background task scheduler.
  if (getTaskContinuationAuthor(context)) return {};
  const metadata = context?.metadata;
  const isBackgroundTaskDispatch =
    typeof metadata?.taskId === 'string' && typeof metadata?.taskRunId === 'string';
  return isBackgroundTaskDispatch
    ? {
        sourceDetail: 'background_task_execution',
      }
    : {};
};

/** How long a background send waits for the chat's running turn to end before giving up. */
const BACKGROUND_SEND_BUSY_WAIT_MS = 30 * 60_000;
const BACKGROUND_SEND_BUSY_POLL_MS = 5_000;

/**
 * Unified tool for chat management
 * Actions: send_message, view, list, get, search, rename, delete, delete_all, refresh, errors
 */
export class ChatTool extends ChatInvocationTool {
  private chatHistoryTool: ChatHistoryTool;

  constructor(
    agentService: EmployeeManagementService,
    sessionOrchestrator: ChatOrchestratorService,
    chatHistoryTool: ChatHistoryTool
  ) {
    super(agentService, sessionOrchestrator);
    this.chatHistoryTool = chatHistoryTool;
  }

  get id(): string {
    return 'p1_chat';
  }

  get name(): string {
    return 'p1_chat';
  }

  get displayName(): string {
    return 'Chat';
  }

  get description(): string {
    return 'Unified chat management. To summarize Codex tasks, discover chats with action="list" and history_source="codex". Follow nextOffset until hasMore is false. Read transcripts with action="get", session_id, employee_id, and include_tool_executions=false. Read one chat at a time so requests do not queue behind the same native history reader. If hasOlderMessages is true, use nextMessageCursor as message_cursor for more messages. Report any unread histories. Catalogue titles and statuses do not establish task outcomes. Use action="search" to find a specific chat and action="send_message" to create or continue chats. Other actions: queue_message, view, set_agent_mode, set_voice_mode, set_provider_settings, and rename/delete/delete_all/refresh/errors.';
  }

  get shortDescription(): string {
    return 'Unified chat management';
  }

  get categories(): string[] {
    return ['System', 'Chat'];
  }

  private isAutopilotEnabled(args: {
    enable_agent_mode?: unknown;
    enable_autopilot?: boolean;
  }): boolean {
    return (
      args.enable_agent_mode === true ||
      (args as { enable_autopilot?: boolean }).enable_autopilot === true
    );
  }

  private async getMessageAuthorMetadata(
    targetEmployeeId: string,
    context?: ToolExecutionContext,
    targetSessionId?: string
  ): Promise<{ author: import('@aglit-ai/types/generated/runtime-api-types').MessageAuthor }> {
    const continuationAuthor = getTaskContinuationAuthor(context);
    if (continuationAuthor) return { author: continuationAuthor };
    const employeeAuthor = getEmployeeReportAuthor(context);
    if (employeeAuthor) return { author: employeeAuthor };
    if (context?.metadata?.completionProofFollowUp === true) {
      return { author: isMessageAuthor(context.metadata.reviewerAuthor)
        ? context.metadata.reviewerAuthor : COMPLETION_REVIEWER_AUTHOR };
    }
    // The scheduler deliberately omits the calling agent and uses a hidden transport
    // session for initial dispatch. Preserve its canonical run provenance separately.
    const scheduledOrigin = getScheduledTaskOrigin(context);
    if (scheduledOrigin) {
      const author = await this.agentService.getAgent(scheduledOrigin.employeeId).catch(() => null);
      if (!author) return { author: { kind: 'system', id: 'task-scheduler', displayName: 'Task automation' } };
      let deviceId: string | undefined;
      try {
        deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
      } catch {
        // Optional provenance must not prevent the durable task from launching.
      }
      return {
        author: {
          kind: 'agent',
          id: author.id,
          displayName: author.name?.trim() || author.id,
          ...(deviceId ? { origin: { ...scheduledOrigin, deviceId } } : {}),
        },
      };
    }
    if (context?.metadata?.localSdkOperator === true) {
      const sourceSessionId = typeof context.metadata.cliSourceSessionId === 'string' ? context.metadata.cliSourceSessionId : context.sessionId;
      const origin = await resolveMessageOrigin({ employeeId: context.employeeId, sessionId: sourceSessionId });
      const author = await resolveLocalSdkMessageAuthor(container.resolve(FileStorageManager), origin, sourceSessionId);
      return { author: author ?? { kind: 'unknown', id: 'unresolved-cli-sender', displayName: 'Unauthenticated CLI sender' } };
    }
    const { getNativeToolCaller } = await import('../../../../provider/codex-runtime-tools');
    const native = getNativeToolCaller();
    if (native) {
      const [agent, origin] = await Promise.all([
        this.agentService.getAgent(native.employeeId).catch(() => null),
        resolveMessageOrigin(native),
      ]);
      return {
        author: {
          kind: 'agent',
          id: native.employeeId,
          displayName: agent?.name?.trim() || native.employeeId,
          ...(origin ? { origin } : {}),
        },
      };
    }
    // The execution boundary installs these verified principals independently of
    // delivery flags. Signed continuation/employee/reviewer provenance above wins.
    const remoteAuth = context?.metadata?.remoteAuth as { userEmail?: unknown } | undefined;
    const authenticatedUserAuthor = await resolveAuthenticatedMessageAuthor(container.resolve(FileStorageManager), remoteAuth?.userEmail);
    if (authenticatedUserAuthor) return { author: authenticatedUserAuthor };
    const sourceEmployeeId = context?.employeeId;
    if (!sourceEmployeeId) {
      return { author: { kind: 'unknown', id: 'unresolved-message-sender', displayName: 'Unknown sender' } };
    }
    const author = await this.agentService.getAgent(sourceEmployeeId).catch(() => null);
    const origin = author ? await resolveMessageOrigin(context) : undefined;
    return author
      ? {
          author: {
            kind: 'agent',
            id: author.id,
            displayName: author.name?.trim() || author.id,
            ...(origin ? { origin } : {}),
          },
        }
      : { author: { kind: 'unknown', id: 'unresolved-message-sender', displayName: 'Unknown sender' } };
  }

  private async prepareAttributedMessage(
    message: string,
    employeeId: string,
    sessionId: string,
    sessionPath: string | null,
    context?: ToolExecutionContext
  ): Promise<string> {
    const metadata = await this.getMessageAuthorMetadata(employeeId, context, sessionId);
    const author = metadata.author;
    // Only the current authenticated call can identify a human sender. The
    // persisted task/session requester is an audience, not the sender of a turn.
    const remoteAuth = context?.metadata?.remoteAuth as { userEmail?: string } | undefined;
    const senderEmail =
      context?.metadata?.userInitiated === true && typeof remoteAuth?.userEmail === 'string'
        ? remoteAuth.userEmail
        : undefined;
    return withMessageSenderContext(
      message,
      author,
      sessionPath ? this.readSessionRequestedByEmail(sessionPath) : null,
      senderEmail,
      getTaskContinuationAuthor(context)?.role === 'manager',
      author?.kind === 'user' ? (await this.agentService.getAgent(employeeId, { skipProviderHydration: true }))?.hints : undefined,
      hasUnresolvedSessionTodos(sessionPath)
    );
  }

  private notifyAgentToAgentMessage(
    targetEmployeeId: string,
    targetAgentName: string,
    sessionId: string,
    message: string,
    authorMetadata: Record<string, unknown>,
    context?: ToolExecutionContext,
    initialTaskDispatch = false
  ): void {
    const author = authorMetadata.author as
      | { kind?: string; id?: string; displayName?: string; role?: string }
      | undefined;
    if (
      author?.kind !== 'agent' ||
      !author.id ||
      author.id === targetEmployeeId ||
      author.role === 'operator' ||
      context?.metadata?.completionProofFollowUp === true ||
      (initialTaskDispatch && Boolean(getTaskContinuationAuthor(context)))
    )
      return;
    void this.agentService
      .sendAgentMessagePushNotification(
        targetEmployeeId,
        targetAgentName,
        sessionId,
        author.displayName?.trim() || author.id,
        message
      )
      .catch(error => console.warn('[ChatTool] Failed to send agent message push:', error));
  }

  private isPassiveCoordinationMessage(
    employeeId: string,
    sessionId: string,
    context?: ToolExecutionContext
  ): boolean {
    // Coordination retains agent attribution and cannot clear human Stop or approval
    // state. It may still request a continuation through the normal dispatcher.
    if (
      context?.metadata?.userInitiated === true ||
      (context?.sessionId === sessionId && this.resolveTaskRuntimeIdentity(context))
    ) {
      return false;
    }
    return (
      context?.metadata?.completionProofFollowUp === true ||
      Boolean(context?.sessionId && context.sessionId !== sessionId) ||
      Boolean(context?.employeeId && context.employeeId !== employeeId)
    );
  }

  async execute(args: P1ChatInput, context?: ToolExecutionContext): Promise<CallToolResult> {
    args = { ...args };
    const rawAction = (args as any).action as unknown;
    if (typeof rawAction === 'string' && rawAction.trim().toLowerCase() === 'create') {
      return this.createErrorResult(
        'Unsupported action: create. To start a new chat session, use action="send_message" with message and employee_id.'
      );
    }
    const action = normalizeChatAction(rawAction);
    if ((action === 'send_message' || action === 'queue_message') &&
        containsReservedAttribution((args as { message?: unknown }).message)) {
      return this.createErrorResult('Send the message body only. Sender attribution is set by the runtime.');
    }

    if (Object.prototype.hasOwnProperty.call(args, 'model_connection_source') &&
        (action !== 'send_message' || (args as { model_connection_source?: unknown }).model_connection_source !== 'device')) {
      return this.createErrorResult('model_connection_source must be device for send_message. No chat action was performed.');
    }

    if (!action) {
      return this.createErrorResult(
        `action is required. Valid actions: ${VALID_CHAT_ACTIONS.join(', ')}. Use action="send_message" to start or continue a session.`
      );
    }

    const unsupportedTargetAliases = [
      ['sessionId', 'session_id'],
      ['taskId', 'task_id'],
      ['employeeId', 'employee_id'],
      ['workspaceId', 'workspace_id'],
      ['createSessionId', 'create_session_id'],
      ['chatModel', 'chat_model'],
      ['modelConnectionSource', 'model_connection_source'],
      ['reasoningEffort', 'reasoning_effort'],
      ['toolIds', 'tool_ids'],
      ['completionMode', 'completion_mode'],
      ['awaitFinalMessage', 'await_final_message'],
      ['awaitResponse', 'await_response'],
    ] as const;
    for (const [unsupportedKey, canonicalKey] of unsupportedTargetAliases) {
      if (Object.prototype.hasOwnProperty.call(args, unsupportedKey)) {
        return this.createErrorResult(
          `Unsupported p1_chat parameter '${unsupportedKey}'. Use the schema-defined '${canonicalKey}' parameter. No chat action was performed.`
        );
      }
    }

    let normalizedArgs =
      typeof rawAction === 'string' && rawAction.trim().toLowerCase() !== action
        ? ({ ...(args as Record<string, any>), action } as P1ChatInput)
        : args;

    const targetArgs = normalizedArgs as {
      task_id?: string;
      session_id?: string;
      employee_id?: string;
    };
    const existingSession =
      targetArgs.session_id && targetArgs.session_id !== 'hidden'
        ? this.resolveExistingSession(
            this.resolveEmployeeId(targetArgs.employee_id, context)!,
            targetArgs.session_id
          )
        : null;
    if (
      'task_id' in normalizedArgs ||
      (targetArgs.session_id && targetArgs.session_id !== 'hidden' && !existingSession)
    ) {
      try {
        const taskService = this.resolveTaskService();
        if (!taskService && 'task_id' in normalizedArgs)
          return this.createErrorResult(
            'Task chat lookup is unavailable. No chat action was performed.'
          );
        if (taskService) {
          const deviceId = getLocalSessionDeviceId();
          const identifier = targetArgs.task_id?.trim() || targetArgs.session_id?.trim();
          const task = identifier ? (await taskService.getTaskForLifecycle(identifier)) ??
            (/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(identifier)
              ? await taskService.resolveTaskByTicketId(identifier.toUpperCase()) : null) : null;
          if (task && (action === 'send_message' || action === 'queue_message') &&
              !task.reassignment && !task.delegatedExecution && deviceId.trim()) {
            const config = task.sequence?.tool?.config;
            const owner = config?.employeeId?.trim();
            const target = resolveTaskChatTarget(task, deviceId, owner);
            const send = normalizedArgs as SendMessageTextInput;
            if (owner && config?.toolId === 'p1_chat' && config.arguments?.action === 'send_message' &&
                (!target || (target.deviceId === deviceId && target.employeeId === owner)) &&
                (!send.employee_id || send.employee_id.trim() === owner) && !send.create_session_id &&
                (!send.session_id || [identifier, task.id, task.ticketId, target?.sessionId].includes(send.session_id.trim())) &&
                (targetArgs.task_id === undefined || targetArgs.task_id.trim())) {
              const session = target?.sessionId;
              const location = session ? this.getSessionPath(owner, session) : null;
              const saved = location && fs.existsSync(location) ? readSessionConfig(location) : null;
              if ((saved?.taskId && saved.taskId !== task.id) || (saved?.employeeId && saved.employeeId !== owner))
                throw new Error('Task chat ownership differs.');
              const started = () => !!location && (isStagedHandoffSession(location) ||
                readSessionUserTurnTimestamps(location).length > 0);
              const id = send.client_message_id?.trim() || context?.id || randomUUID();
              if (session && session === context?.sessionId && owner === context.employeeId &&
                  !context.metadata?.userInitiated && !getTaskContinuationAuthor(context) && !started())
                throw new Error('Cannot send a queued reply to the calling session.');
              if (typeof send.message === 'string' && send.message.trim() &&
                  (!started() || send.client_message_id)) {
                const files: AttachmentArg[] = [...(send.attachments ?? [])];
                if (send.image_attachment?.path) files.push({ path: send.image_attachment.path, mimeType: send.image_attachment.mime_type });
                const attachments = await this.processAttachments(files, location ?? PathManager.getUserDataPath());
                const { author } = await this.getMessageAuthorMetadata(owner, context, session);
                if (saveFirstInput(task.id, owner, { id, message: send.message, author, attachments }, candidate =>
                  candidate ? readSessionUserTurnTimestamps(this.getSessionPath(owner, candidate)).length > 0 :
                    started() || task.status === 'completed' || task.status === 'ready_for_review')) {
                  const summary = 'Saved for the first run.';
                  return { content: [{ type: 'text', text: summary }], _meta: {
                    success: true, savedForFirstRun: true, taskId: task.id, employeeId: owner,
                    clientMessageId: id, summary,
                  } };
                }
              }
              if (!started()) throw new Error('Task chat is unavailable for this message.');
            }
          }
          const resolvedArgs = await resolveChatTaskInput(normalizedArgs, { deviceId }, async () => task);
          if (resolvedArgs !== normalizedArgs) {
            const target = resolvedArgs as { employee_id: string; session_id: string };
            this.assertSessionExists(target.employee_id, target.session_id);
          }
          normalizedArgs = resolvedArgs;
        }
      } catch (error) {
        return this.createErrorResult(
          error instanceof Error ? error.message : 'Task chat unavailable.'
        );
      }
    }

    // Exhaustive switch ensures all actions are handled
    switch (action) {
      case 'list_pending_requests':
        try {
          return this.createSuccessResult(await listPendingRequests(
            normalizedArgs as Extract<P1ChatInput, { action: 'list_pending_requests' }>, context));
        } catch (error) {
          return this.createErrorResult(error instanceof Error ? error.message : 'Pending requests unavailable');
        }
      // Direct actions
      case 'send_message':
        return this.withMessagePresentation(
          await this.sendMessage(normalizedArgs as SendMessageInput, context),
          normalizedArgs as SendMessageInput,
          context
        );
      case 'queue_message': {
        const queueArgs = normalizedArgs as QueueMessageInput & { client_message_id?: string };
        const clientMessageId = queueArgs.client_message_id?.trim();
        const sessionId = this.resolveSessionId(queueArgs.session_id, context);
        const idempotencyKey =
          clientMessageId && sessionId ? `${sessionId}:${clientMessageId}` : null;
        return runIdempotentQueuedChatMessage(idempotencyKey, async () =>
          this.withMessagePresentation(
            await this.queueMessage(queueArgs, context),
            queueArgs,
            context
          )
        );
      }
      case 'view':
        return this.viewChat(normalizedArgs as ViewInput, context);
      case 'set_agent_mode':
        return this.setAgentMode(normalizedArgs as SetAgentModeArgs, context);
      case 'set_voice_mode':
        return this.setVoiceMode(normalizedArgs as SetVoiceModeInput, context);
      case 'set_provider_settings':
        return this.setProviderSettings(normalizedArgs as SetProviderSettingsInput, context);
      case 'set_type':
        return this.setType(normalizedArgs as Extract<P1ChatInput, { action: 'set_type' }>, context);

      // History actions delegated to ChatHistoryTool
      case 'list':
      case 'get':
      case 'search':
      case 'rename':
      case 'add_participant':
      case 'remove_participant':
      case 'delete':
      case 'delete_all':
      case 'refresh':
      case 'errors':
        return this.chatHistoryTool.execute(normalizedArgs as ChatHistoryInput, context);

      default:
        return this.createErrorResult(
          `Unsupported action: ${String(rawAction)}. Valid actions: ${VALID_CHAT_ACTIONS.join(', ')}.`
        );
    }
  }

  private async withMessagePresentation(
    result: CallToolResult,
    args: { message?: string; employee_id?: string },
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (result.isError || !args.message || !context?.employeeId || !context.sessionId) return result;
    const sessionId = result._meta?.sessionId;
    const employeeId = result._meta?.employeeId ?? args.employee_id ?? context.employeeId;
    if (
      typeof sessionId !== 'string' ||
      typeof employeeId !== 'string' ||
      (employeeId === context.employeeId && sessionId === context.sessionId)
    )
      return result;
    try {
      const author = await this.getMessageAuthorMetadata(employeeId, context, sessionId);
      const destination = await resolveMessageOrigin({ ...context, employeeId, sessionId });
      const recipient = await this.agentService.getAgent(employeeId, { skipProviderHydration: true });
      const presentation = buildTaskMessagePresentation(
        author.author,
        destination,
        args.message,
        recipient?.name
      );
      return { ...result, _meta: { ...result._meta, ...presentation } };
    } catch {
      // A receipt failure must not turn accepted delivery into an unsafe retry.
      return result;
    }
  }

  /**
   * Queue a message to be injected into the next tool response as x_aglit_user_msg
   */
  private async queueMessage(
    args: QueueMessageInput,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const message = args.message;
    if (!message?.trim()) {
      return this.createErrorResult('message is required for queue_message action.');
    }

    const sessionId = this.resolveSessionId(args.session_id, context);
    if (!sessionId) {
      return this.createErrorResult('session_id is required for queue_message action.');
    }
    const requestedEmployeeId = this.resolveEmployeeId(args.employee_id, context);
    // The authenticated request boundary moves the composer/STT flag into trusted
    // execution metadata and strips it from tool arguments. Use the same provenance
    // for the self-reply guard and delivery policy.
    const executionMetadata = context?.metadata as Record<string, unknown> | undefined;
    const userInitiated =
      executionMetadata?.userInitiated === true ||
      (args as QueueMessageInput & { __userInitiated?: boolean }).__userInitiated === true;
    if (
      context?.id &&
      sessionId === context.sessionId &&
      requestedEmployeeId === context.employeeId &&
      !userInitiated &&
      !getTaskContinuationAuthor(context)
    ) {
      return this.createErrorResult(
        'queue_message cannot deliver an assistant reply to its own session. Answer the user in the native assistant response.'
      );
    }
    const clientMessageId = (
      args as QueueMessageInput & { client_message_id?: string }
    ).client_message_id?.trim();
    const existingSession = requestedEmployeeId
      ? this.resolveExistingSession(requestedEmployeeId, sessionId)
      : null;
    const requestedSessionPath = existingSession?.sessionPath ?? null;
    const requestedSessionConfig = requestedSessionPath
      ? readSessionConfig(requestedSessionPath)
      : null;
    const resolvedSession =
      requestedEmployeeId &&
      existingSession &&
      (!requestedSessionConfig?.employeeId || requestedSessionConfig.employeeId === requestedEmployeeId)
        ? existingSession
        : null;
    const requestedAgent =
      requestedEmployeeId && resolvedSession?.employeeId === requestedEmployeeId
        ? await this.agentService.getAgent(requestedEmployeeId, { skipProviderHydration: true })
        : null;
    // A queue receipt must refer to an existing local chat. Never turn a misspelled
    // agent/employee id or a remote session id into a new local mailbox, and never
    // silently retarget an explicit agent through the legacy session lookup.
    if (
      !requestedEmployeeId ||
      !resolvedSession ||
      resolvedSession.employeeId !== requestedEmployeeId ||
      !requestedAgent
    ) {
      return this.createErrorResult(
        'queue_message requires an existing local chat owned by the canonical employee_id. It cannot create a chat or route a message to another device.'
      );
    }
    const employeeId = requestedEmployeeId;
    const projectSyncNotice = message.startsWith('Project synchronization notice:');
    const passiveCoordination = projectSyncNotice || this.isPassiveCoordinationMessage(
      employeeId ?? '',
      sessionId,
      context
    );
    const continuationAuthor = getTaskContinuationAuthor(context);
    const queuedMessageSource =
      passiveCoordination || continuationAuthor
        ? 'agent_coordination'
        : executionMetadata?.recoveredProviderRestart === true
          ? 'task_provider_recovery'
          : 'queued_user_message';

    // A queued message is a real user turn even when it is delivered through
    // the next in-flight tool result. Reset the previous turn before enqueueing
    // so respond_to_user can finalize this turn instead of being rejected and
    // triggering another durable recovery invocation.
    if (!passiveCoordination) {
      clearFinalizedFlag(sessionId);
      clearClarificationFlag(sessionId);
    }

    try {
      const pendingMessageService = container.resolve(PendingUserMessageService);
      const authorMetadata = await this.getMessageAuthorMetadata(employeeId ?? '', context, sessionId);
      const deliveryMessage = await this.prepareAttributedMessage(
        message,
        employeeId ?? '',
        sessionId,
        resolvedSession?.sessionPath ?? (employeeId ? this.getSessionPath(employeeId, sessionId) : null),
        context
      );
      // The mailbox owns acceptance; a timeline row is only a projection. Log before
      // starting an idle provider, using the acceptance time to preserve turn ordering.
      const existingMessagePath =
        resolvedSession?.sessionPath ?? (employeeId ? this.getSessionPath(employeeId, sessionId) : null);
      const alreadyLogged = Boolean(
        clientMessageId &&
        existingMessagePath &&
        readRecentSessionTimelineEntries(existingMessagePath, { limit: 256 }).some(
          entry =>
            (entry.metadata as Record<string, unknown> | undefined)?.clientMessageId ===
            clientMessageId
        )
      );
      const messageTimestamp = new Date();
      const sessionPath = resolvedSession.sessionPath;
      const explicitInactiveResume = args.resume_inactive_session;
      const employeeReportScope = getEmployeeReportScope(context);
      const acceptedEmployeeReport =
        employeeId && shouldWakeForEmployeeReport(context) && employeeReportScope
          ? isAcceptedEmployeeReport(
              context,
              await container
                .resolve(TaskService)
                .getTaskForExecution(employeeReportScope.taskId),
              employeeId,
              sessionId
            )
          : false;

      const dispatcher = getFollowUpDispatcher();
      const messageId = clientMessageId ?? randomUUID();
      const canReleaseNativeQuestion = executionMetadata?.explicitTaskContinuation === true &&
        (userInitiated || Boolean(continuationAuthor && continuationAuthor.id !== 'task-runtime'));
      const shouldWake =
        !projectSyncNotice && ((explicitInactiveResume ?? true) ||
          (canReleaseNativeQuestion && executionMetadata?.livePausedTaskContinuation === true)) &&
        (!isEmployeeReportContext(context) || shouldWakeForEmployeeReport(context)) &&
        (context?.metadata?.completionProofFollowUp !== true || explicitInactiveResume === true) &&
        !acceptedEmployeeReport &&
        (explicitInactiveResume === true || this.sessionExists(sessionPath));
      if (!passiveCoordination) await this.persistTaskRuntimeIdentity(sessionPath, context);
      if (
        !projectSyncNotice && shouldReleaseManualStopForFollowUp({
          manuallyStopped:
            wasSessionUserCancelled(sessionId) ||
            ['stopped', 'cancelled'].includes(readSessionConfig(sessionPath)?.terminalReason ?? ''),
          userInitiated,
          explicitInactiveResume,
        })
      ) {
        clearUserCancelledFlag(sessionId);
        await clearSessionTerminalState(sessionId, employeeId, sessionPath);
      }
      // Prepare before publishing the mailbox entry. A crash between publication and
      // ready is recovered from this exact message ID, without scanning old conversations.
      const dispatchRecord = shouldWake
        ? await dispatcher.prepare({
            employeeId,
            sessionId,
            sessionPath,
            messageId,
            userInitiated,
          })
        : null;
      if (projectSyncNotice) {
        if (explicitInactiveResume !== false || !context?.employeeId || !context.sessionId) {
          return this.createErrorResult('Project synchronization notices require a project chat and non-waking delivery.');
        }
        const [{ readReassignmentProject }, { isProjectFreezeRecipient }] = await Promise.all([
          import('../../../../devices/task-reassignment-project'),
          import('../../../../chat/project-chat-index'),
        ]);
        const storage = container.resolve(FileStorageManager);
        const source = this.resolveExistingSession(context.employeeId, context.sessionId);
        const project = source && await readReassignmentProject(storage, context.employeeId, source.sessionPath);
        if (!project || !await isProjectFreezeRecipient(storage, project.groupId, { employeeId, sessionId, sessionPath }, context.sessionId) ||
            wasSessionUserCancelled(sessionId)) {
          return this.createErrorResult('This project task is no longer eligible for a synchronization notice. No message was queued.');
        }
      }
      const newlyAccepted = pendingMessageService.queue(sessionId, deliveryMessage, {
        displayMessage: message,
        source: queuedMessageSource,
        idempotencyKey: messageId,
      });
      try {
        // Older retries can fall outside the recent window. Check known repeats so a
        // missing history entry after a crash is repaired without duplicating an existing one.
        const loggedEarlier = !newlyAccepted && !alreadyLogged && clientMessageId &&
          (await readRecentSessionTimelineEntriesAsync(sessionPath, {
            roles: ['user'],
            limit: 1,
            predicate: entry =>
              (entry.metadata as Record<string, unknown> | undefined)?.clientMessageId === clientMessageId,
          })).length > 0;
        if (!alreadyLogged && !loggedEarlier) {
          await container.resolve(ChatHistoryService).logUserMessage(sessionId, employeeId, {
            content: message,
            timestamp: messageTimestamp,
            metadata: {
              source: continuationAuthor ? 'manager_task_follow_up' : queuedMessageSource,
              ...authorMetadata,
              ...(args.isMarkdown === true ? { isMarkdown: true } : {}),
              clientMessageId: messageId,
            },
          });
          this.notifyAgentToAgentMessage(
            employeeId,
            requestedAgent.name ?? employeeId,
            sessionId,
            message,
            authorMetadata,
            context
          );
        }
      } catch (error) {
        console.warn('[ChatTool] Failed to project accepted follow-up to chat history', error);
      }
      let resumedInactiveSession = false;
      let wakeInBackground = false;
      let deliveredToWaitingClarification = false;
      let nativeQuestionReleased = false;
      let noPendingRequest = false;
      let nativeQuestionDecline: string | undefined;
      let pendingNativeApproval = false;
      try {
        // Human composer follow-ups supersede a pending approval. Treat any message other than an
        // explicit approval as rejection so the unresolved tool result releases immediately and
        // the provider can handle the new direction. Passive agent coordination remains excluded.
        const waitingReply =
          passiveCoordination ||
          !userInitiated ||
          continuationAuthor ||
          executionMetadata?.explicitTaskContinuation === true ||
          isEmployeeReportContext(context)
            ? undefined
            : await this.agentService.resolvePendingApprovalFromUserMessage?.({
                sessionId,
                message,
                unknownIntentBehavior: 'reject',
                explicitIntentOnly: false,
              });
        if (waitingReply?.action === 'reply' && waitingReply.success) {
          if (waitingReply.handled) {
            deliveredToWaitingClarification = true;
          }
        }
      } catch (waitingReplyError) {
        console.warn(
          `⚠️ [ChatTool] Failed to deliver follow-up to waiting clarification for ${sessionId}:`,
          waitingReplyError
        );
      }

      if (dispatchRecord) {
        try {
          if (deliveredToWaitingClarification) {
            await dispatcher.forget(dispatchRecord);
          } else {
            await dispatcher.ready(dispatchRecord);
            if (canReleaseNativeQuestion && !context?.abortSignal?.aborted) {
              try {
                const { releaseNativeQuestionForTaskContinuation } = await import('../../../../provider/codex-native-user-input');
                const release = await releaseNativeQuestionForTaskContinuation({
                  employeeId,
                  sessionId,
                  sessionPath,
                  canDeliver: () => {
                    const config = readSessionConfig(sessionPath);
                    return !context?.abortSignal?.aborted && !wasSessionUserCancelled(sessionId) &&
                      config?.pausedByUser !== true && !['stopped', 'cancelled'].includes(config?.terminalReason ?? '');
                  },
                });
                if (release.released) nativeQuestionReleased = true;
                else {
                  nativeQuestionDecline = release.reason;
                  noPendingRequest = release.noPendingRequest === true;
                  pendingNativeApproval = release.pendingApproval === true;
                }
              } catch (questionError) {
                nativeQuestionDecline = 'closing the question failed';
                console.warn('[ChatTool] Could not release the native question for a queued continuation', questionError);
              }
            }
            // One attempt for prompt response; lifecycle release and the bounded recovery
            // sweep own subsequent attempts. No sleeps or restart ladder in ingress.
            // The mailbox and ready record are durable. Waiting for the first
            // provider event here can exhaust the caller's entire send timeout.
            const queuedComposer = userInitiated && executionMetadata?.queuedComposerFollowUp === true &&
              !requestedSessionConfig?.taskId && !requestedSessionConfig?.taskRunId &&
              !continuationAuthor && !executionMetadata.explicitTaskContinuation;
            if (passiveCoordination || queuedComposer) {
              wakeInBackground = true;
              void dispatcher.dispatch(dispatchRecord).catch(error => {
                console.warn('[ChatTool] Follow-up remains durably pending', error);
              });
            } else {
              resumedInactiveSession = await dispatcher.dispatch(dispatchRecord, noPendingRequest);
            }
          }
        } catch (error) {
          console.warn('[ChatTool] Failed to update dispatch for accepted follow-up', error);
        }
      }

      // The mailbox accepted the message; report whether anything will read it now. A live
      // owner parked on its own question or an approval never consumes the mailbox, and the
      // dispatcher deliberately will not launch a second provider beside it.
      const deliveryOutcome = classifyFollowUpDelivery({
        wakeRequested: Boolean(dispatchRecord),
        deliveredToWaitingClarification,
        resumedInactiveSession,
        nativeQuestionReleased,
        nativeQuestionDecline,
        noPendingRequest,
        launchClaimed: noPendingRequest && hasProviderSessionLaunchClaim(sessionId),
        pendingNativeApproval,
        wakeInBackground,
        ownerState: describeProviderOwnerForSession(sessionId),
      });

      // Immediate provider resume is an optimization, not the delivery boundary. Persist every
      // follow-up that was not handed directly to a provider so transient launch races, HMR, and
      // overlapping managed generations cannot turn an accepted user message into a hard error.
      // Live request_clarification waiters also keep the mailbox: the waiter may already have been
      // consumed before waitForUserReply starts, and the queued copy is how it recovers.
      // clientMessageId is the durable idempotency key, so retries remain exactly-once.
      if (employeeId) {
        try {
          const sessionPath =
            resolvedSession?.sessionPath ?? this.getSessionPath(employeeId, sessionId);
          await updateSessionPrewarmState(sessionPath, {
            hiddenUntilUserMessage: false,
            awaitingUserMessage: false,
            context: null,
          });
        } catch (updateError) {
          console.warn('⚠️ [ChatTool] Failed to update prewarm state:', updateError);
        }
      }

      return {
        content: [
          {
            type: 'text',
            text: deliveredToWaitingClarification
              ? `Your message was delivered to the waiting request_clarification in session ${sessionId}.`
              : resumedInactiveSession
                ? `Session ${sessionId} was idle, so your message was sent as a follow-up and execution restarted.`
                : nativeQuestionReleased
                  ? `Session ${sessionId} was waiting on its own question; that question was closed so the running turn reads your message next.`
                : deliveryOutcome.delivery === 'background_wake'
                  ? `Message saved for session ${sessionId}. A running chat reads it at its next step; an idle one is being woken in the background. Do not send it again; read the chat later with p1_chat action="get".`
                  : deliveryOutcome.delivery === 'live_turn'
                    ? `Message saved for session ${sessionId}; its running turn reads it at the next step.`
                  : deliveryOutcome.delivery === 'not_started'
                    ? `Message saved for session ${sessionId} but NOT delivered: ${deliveryOutcome.blocker} No provider turn started.`
                  : `Message queued for session ${sessionId} without waking it. No response is expected until the session continues.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          action: 'queue_message',
          resumedInactiveSession,
          deliveredToWaitingClarification,
          delivery: deliveryOutcome.delivery,
          ...(deliveryOutcome.blocker ? { deliveryBlocker: deliveryOutcome.blocker } : {}),
        },
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to queue message: ${errorMsg}`);
    }
  }

  /**
   * Send a message - creates new session if no session_id, or sends follow-up if session exists
   */
  private async sendMessage(
    args: SendMessageInput,
    context?: ToolExecutionContext,
    presentation?: Record<string, unknown>
  ): Promise<CallToolResult> {
    const hasAudioPath = this.isAudioSendMessage(args);
    const hasMessage = this.isTextSendMessage(args);
    const completionMode = this.resolveCompletionMode(args);
    const awaitResponse = completionMode !== 'queued';
    const awaitFinalMessage = completionMode === 'finalized';
    const focusInput = (args as { focus?: unknown }).focus;
    const focusRequested =
      typeof focusInput === 'undefined' ? false : parseSessionFocusFlag(focusInput);
    const requestedMode =
      (args as { mode?: string }).mode === 'voice' || (args as { mode?: string }).mode === 'text'
        ? ((args as { mode?: 'text' | 'voice' }).mode ?? 'text')
        : 'text';
    const hints = parseSessionHints((args as {hints?:unknown}).hints);
    if (hints && (hasAudioPath || args.session_id)) {
      return this.createErrorResult('Hints require a new text chat.');
    }
    if (!hasMessage && !hasAudioPath) {
      return this.createErrorResult('message or audio_path is required for send_message action.');
    }
    if (
      'hidden' in args ||
      args.session_id?.trim() === 'hidden' ||
      args.create_session_id?.trim() === 'hidden'
    ) {
      return this.createErrorResult('Hidden chat invocation is no longer supported. Send the message to a persisted chat.');
    }

    const employeeId = this.resolveSendMessageEmployeeId(args, context);
    if (!employeeId) {
      return this.createErrorResult('Agent ID is required.');
    }

    let agentConfig = await this.agentService.getAgent(employeeId);
    if (!agentConfig) {
      return this.createErrorResult(`Agent '${employeeId}' is not registered.`);
    }
    const explicitToolIds = normalizeExplicitToolIds((args as { tool_ids?: unknown }).tool_ids);

    const explicitSessionId =
      typeof args.session_id === 'string' && args.session_id.trim().length > 0
        ? args.session_id.trim()
        : null;
    const explicitCreateSessionId =
      typeof (args as { create_session_id?: string }).create_session_id === 'string' &&
      (args as { create_session_id?: string }).create_session_id!.trim().length > 0
        ? (args as { create_session_id?: string }).create_session_id!.trim()
        : null;
    const creationOptions = args as { participants?: string[]; notifications?: boolean; require_review?: boolean };
    if (explicitSessionId &&
      (creationOptions.participants || creationOptions.notifications !== undefined || creationOptions.require_review !== undefined)) {
      return this.createErrorResult('Participants, notifications and require_review apply only when starting a new chat.');
    }
    if (explicitSessionId && explicitCreateSessionId) {
      return this.createErrorResult(
        'Provide either session_id for an existing chat or create_session_id for a new chat, not both.'
      );
    }
    const contextSessionId = this.resolveReusableContextSessionId(employeeId, context);
    const sessionId =
      explicitSessionId ??
      explicitCreateSessionId ??
      (contextSessionId && contextSessionId !== 'hidden' ? contextSessionId : null);
    const resolvedExistingSession =
      sessionId && sessionId !== 'hidden' ? this.resolveExistingSession(employeeId, sessionId) : null;
    const sessionPathForProvider =
      resolvedExistingSession?.sessionPath ??
      (sessionId && sessionId !== 'hidden' ? this.getSessionPath(employeeId, sessionId) : null);
    // Keep an existing chat's selection unless its settings are changed explicitly.
    if (sessionPathForProvider && this.sessionExists(sessionPathForProvider)) {
      const saved = readSessionConfig(sessionPathForProvider);
      if (saved?.providerSource === 'session' && saved.providerSettings?.chatProvider) {
        const requestedProvider = args.provider?.trim();
        const requestedModel = args.chat_model?.trim();
        const savedProvider = normalizeProviderInput(saved.providerSettings.chatProvider);
        const savedModel = saved.providerSettings.chatModel;
        // The scheduler reuses the task's chat. Only its own saved send action can
        // change the model and effort here. Ordinary follow-ups keep the chat pin.
        const run = explicitCreateSessionId && explicitCreateSessionId === context?.sessionId &&
          requestedProvider === savedProvider && requestedModel && !isProviderDefaultModelSelection(requestedModel)
          ? this.resolveTaskRuntimeIdentity(context) : null;
        const task = run && saved.taskId === run.taskId
          ? await this.resolveTaskService()?.getTaskForExecution(run.taskId) : null;
        const config = task?.sequence?.tool?.config;
        const action = config?.arguments;
        const taskSelection = task?.status === 'active' && task.chatSessionId === sessionId &&
          config?.employeeId === employeeId && config.toolId === 'p1_chat' &&
          action?.action === 'send_message' && action.create_session_id === '{{workflow.sessionId}}' &&
          action.provider === requestedProvider && action.chat_model === requestedModel &&
          (task.complexity ?? action.reasoning_effort) === args.reasoning_effort;
        if (!taskSelection && (
          (requestedProvider && normalizeProviderInput(requestedProvider) !== savedProvider) ||
          (requestedModel && requestedModel !== savedModel &&
            !(isProviderDefaultModelSelection(requestedModel) && !savedModel))
        )) {
          const requested = [requestedProvider, requestedModel].filter(Boolean).join(' / ');
          const current = [savedProvider, savedModel].filter(Boolean).join(' / ');
          return this.createErrorResult(
            `The send requested ${requested}, but this chat uses ${current}. Update the chat's model settings or send with the saved selection. No message was sent.`
          );
        }
        if (taskSelection && requestedModel && requestedModel !== savedModel && savedProvider) {
          // Check the selected connection before writing a different model. Never
          // replace an account, enable proxy access, or persist an unavailable choice.
          const storage = container.resolve(FileStorageManager);
          try {
            await prepareSelectedUserModelConnection(storage);
            if (!hasUserModelConnectionBroker() || saved.providerSettings.useModelProxy === undefined) {
              return this.createErrorResult('Verify the task chat’s model connection before switching models. No message was sent.');
            }
            const route = await discoverExplicitModelRoute(storage, {
              model: requestedModel, provider: savedProvider,
              useModelProxy: saved.providerSettings.useModelProxy,
              endpointId: saved.providerSettings.chatEndpointId,
            });
            if (!('provider' in route) || route.provider !== savedProvider) {
              return this.createErrorResult(`The task requests ${requestedModel}, which is unavailable on the chat’s connection. No message was sent.`);
            }
          } catch {
            return this.createErrorResult('Could not verify the task chat’s model connection. No message was sent.');
          }
        }
        args = { ...args };
        delete args.provider;
        delete args.model_connection_source;
        if (!taskSelection || requestedModel === savedModel) delete args.chat_model;
        if (!taskSelection) delete args.reasoning_effort;
      }
    }
    if (args.provider && !normalizeProviderInput(args.provider)) {
      return this.createErrorResult(`Unknown provider ${args.provider}. Choose a supported provider and retry. No message was sent.`);
    }
    const provider = await this.resolveChatProvider({
      requestedProvider: args.provider,
      agentConfig,
      sessionPath: sessionPathForProvider,
    });
    if (!provider) {
      return this.createErrorResult(
        'No chat provider configured. Configure a default provider in system settings, or pass provider explicitly.'
      );
    }

    if (hasAudioPath) {
      return this.sendAudioMessage(
        args,
        employeeId,
        agentConfig,
        provider,
        context,
        awaitFinalMessage
      );
    }

    // Route to follow-up only when a real chat history already exists.
    // Context session IDs may be pre-seeded for tool execution before any chat messages are sent.
    if (sessionId) {
      const resolvedEmployeeId = resolvedExistingSession?.employeeId ?? employeeId;
      const sessionPath =
        resolvedExistingSession?.sessionPath ?? this.getSessionPath(employeeId, sessionId);
      // Task creation itself writes a lifecycle event. It is not a user turn.
      const openingTask = this.resolveTaskRuntimeIdentity(context);
      const firstTaskTurn = openingTask && !isStagedHandoffSession(sessionPath) &&
        !readSessionUserTurnTimestamps(sessionPath).length;
      const hasConversationHistory = !firstTaskTurn && this.sessionExists(sessionPath);

      if (hasConversationHistory && hints) {
        const owner = explicitCreateSessionId && explicitCreateSessionId === context?.sessionId
          ? this.resolveTaskRuntimeIdentity(context) : null;
        const task = owner && await this.resolveTaskService()?.getTaskForExecution(owner.taskId);
        if (!task || task.chatSessionId !== sessionId || task.sequence?.tool?.config?.employeeId !== employeeId ||
            JSON.stringify(parseSessionHints(task.sequence.tool.config.arguments?.hints)) !== JSON.stringify(hints))
          return this.createErrorResult('Cannot change hints on an existing chat.');
        await installSessionHints(sessionPath, hints);
      }
      if (!hasConversationHistory && explicitSessionId && !firstTaskTurn) {
        return this.createErrorResult(
          `Session '${sessionId}' does not exist for agent '${employeeId}'. Verify the owning agent and device before retrying this existing session. For a delegated employee task, use p1_employee action="continue" with the original task and employee identifiers. Do not create a replacement chat to recover a missing session.`
        );
      }

      if (!hasConversationHistory) {
        return this.createChat(
          args as SendMessageTextInput,
          employeeId,
          this.resolveInvocationAgentConfig(agentConfig, undefined, explicitToolIds),
          provider,
          context,
          awaitResponse,
          awaitFinalMessage,
          explicitCreateSessionId ?? (firstTaskTurn ? sessionId : undefined),
          focusRequested,
          requestedMode
        );
      }

      if (creationOptions.participants || creationOptions.notifications !== undefined || creationOptions.require_review !== undefined) {
        return this.createErrorResult('Use a new chat ID for creation options.');
      }
      return this.sendFollowUp(
        args as SendMessageTextInput,
        resolvedEmployeeId,
        sessionId,
        this.resolveInvocationAgentConfig(agentConfig, sessionPath, explicitToolIds),
        provider,
        context,
        awaitFinalMessage,
        awaitResponse,
        focusRequested,
        requestedMode,
        presentation
      );
    } else {
      return this.createChat(
        args as SendMessageTextInput,
        employeeId,
        this.resolveInvocationAgentConfig(agentConfig, undefined, explicitToolIds),
        provider,
        context,
        awaitResponse,
        awaitFinalMessage,
        undefined,
        focusRequested,
        requestedMode
      );
    }
  }

  private async sendAudioMessage(
    args: SendMessageInput,
    employeeId: string,
    agentConfig: AgentConfig,
    provider: Provider,
    context?: ToolExecutionContext,
    awaitFinalMessage: boolean = false
  ): Promise<CallToolResult> {
    const rawPath = this.isAudioSendMessage(args) ? args.audio_path : undefined;
    if (!rawPath) {
      return this.createErrorResult('audio_path is required for audio send_message.');
    }
    const normalized = normalizeInputPath(rawPath);
    const resolvedPath = path.isAbsolute(normalized)
      ? normalized
      : path.resolve(process.cwd(), normalized);
    if (!fs.existsSync(resolvedPath)) {
      return this.createErrorResult(`Audio file not found: ${rawPath}`);
    }

    const explicitSessionId =
      typeof args.session_id === 'string' && args.session_id.trim().length > 0
        ? args.session_id.trim()
        : null;
    const explicitCreateSessionId =
      typeof (args as { create_session_id?: string }).create_session_id === 'string' &&
      (args as { create_session_id?: string }).create_session_id!.trim().length > 0
        ? (args as { create_session_id?: string }).create_session_id!.trim()
        : null;
    if (explicitSessionId && explicitCreateSessionId) {
      return this.createErrorResult(
        'Provide either session_id for an existing chat or create_session_id for a new chat, not both.'
      );
    }
    const contextSessionId = this.resolveReusableContextSessionId(employeeId, context);
    const sessionId =
      explicitSessionId ??
      explicitCreateSessionId ??
      (contextSessionId && contextSessionId !== 'hidden' ? contextSessionId : null);
    const resolvedExistingSession =
      sessionId && sessionId !== 'hidden' ? this.resolveExistingSession(employeeId, sessionId) : null;
    let sessionPath: string;
    let createdSessionId = sessionId;
    let createdNewSession = false;
    let effectiveEmployeeId = employeeId;
    let taskMetadata: ChatSessionTaskMetadata | null = null;
    if (sessionId) {
      const existingSessionPath =
        resolvedExistingSession?.sessionPath ?? this.getSessionPath(employeeId, sessionId);
      const hasConversationHistory = this.sessionExists(existingSessionPath);

      if (!hasConversationHistory && explicitSessionId) {
        return this.createErrorResult(
          `Session '${sessionId}' does not exist for agent '${employeeId}'. Verify the owning agent and device before retrying this existing session. For a delegated employee task, use p1_employee action="continue" with the original task and employee identifiers. Do not create a replacement chat to recover a missing session.`
        );
      }

      if (hasConversationHistory) {
        effectiveEmployeeId = resolvedExistingSession?.employeeId ?? employeeId;
        sessionPath = this.assertSessionExists(effectiveEmployeeId, sessionId);
      } else {
        const created = await this.createNewSession(
          employeeId,
          agentConfig,
          explicitCreateSessionId ?? undefined
        );
        createdSessionId = created.sessionId;
        sessionPath = created.sessionPath;
        createdNewSession = true;
      }
    } else {
      const created = await this.createNewSession(employeeId, agentConfig);
      createdSessionId = created.sessionId;
      sessionPath = created.sessionPath;
      createdNewSession = true;
    }

    if (createdNewSession) {
      const sessionContextValue = typeof args.context === 'string' ? args.context.trim() : '';
      const normalizedSessionContext = sessionContextValue.length > 0 ? sessionContextValue : null;
      const resolvedAgentProviderSettings = resolveAgentProviderSettings(agentConfig);
      const explicitProvider =
        typeof args.provider === 'string'
          ? (normalizeProviderInput(args.provider) as Provider | null)
          : null;
      const providerForSession = (explicitProvider ??
        resolvedAgentProviderSettings.chatProvider ??
        provider) as Provider;
      const explicitModel =
        typeof args.chat_model === 'string' && args.chat_model.trim().length > 0
          ? args.chat_model.trim()
          : null;
      const modelForSession =
        explicitModel ??
        resolvedAgentProviderSettings.chatModel ??
        agentConfig.providerSettings?.chatModel ??
        null;

      await this.persistSessionContext(
        sessionPath,
        providerForSession,
        modelForSession,
        normalizedSessionContext,
        agentConfig.version ?? null,
        undefined, undefined, undefined, args.model_connection_source
      );
      await this.persistTaskRuntimeIdentity(sessionPath, context);
      if (createdSessionId) {
        const { policy, error } = await this.configureNewAgentChat(
          args as SendMessageAudioInput & { notifications?: boolean; require_review?: boolean; participants?: string[] },
          employeeId, createdSessionId, sessionPath,
          await this.getMessageAuthorMetadata(employeeId, context, createdSessionId), context
        );
        if (error) return error;
        taskMetadata = await this.ensureTaskForNewChatSession({
          agentChatPolicy: policy,
          sessionId: createdSessionId,
          sessionPath,
          employeeId,
          agentConfig,
          agentName: agentConfig.name ?? employeeId,
          title: this.isTextSendMessage(args) ? this.deriveTaskChatTitle(args.message) : null,
          context,
        });
      }

      if (this.isAutopilotEnabled(args) && createdSessionId) {
        await this.enableAgentMode(createdSessionId, sessionPath);
        await this.persistSessionProjectPath(sessionPath);
      }
    }

    if (this.isAutopilotEnabled(args) && sessionId && !createdNewSession) {
      await this.enableAgentMode(sessionId, sessionPath);
      await this.persistSessionProjectPath(sessionPath);
    }

    const wakeWordOverride = this.isAudioSendMessage(args) ? args.wake_word?.trim() : undefined;
    const wakeWords = this.resolveWakeWords(agentConfig, wakeWordOverride);
    const recordConversationAudio =
      this.isAudioSendMessage(args) && args.record_conversation_audio === true;
    const includeInputAudio = this.isAudioSendMessage(args) && args.include_input_audio === true;
    const simulateRealtime = !this.isAudioSendMessage(args) || args.simulate_realtime !== false;

    const runSessionId = createdSessionId ?? this.generateSessionId();
    let finalMessage: string | undefined;
    const finalTimedOut = false;
    const finalPartials: FinalMessagePartial[] = [];

    // TODO: awaitFinalizedMessage method is not implemented yet, skipping for now
    const result = await this.runVoiceWebSocketConversation({
      sessionId: runSessionId,
      sessionPath,
      employeeId: effectiveEmployeeId,
      agentName: agentConfig.name ?? effectiveEmployeeId,
      audioPath: resolvedPath,
      authorMetadata: await this.getMessageAuthorMetadata(effectiveEmployeeId, context, runSessionId),
      localSdkOperator: context?.metadata?.localSdkOperator === true,
      wakeWords,
      recordConversationAudio,
      includeInputAudio,
      simulateRealtime,
      ttsVoice: agentConfig.providerSettings?.ttsVoice,
      ttsSpeed: agentConfig.providerSettings?.ttsSpeed,
    });

    const responseText = result.responseText || result.transcript || '';
    const conversationAudioPath =
      result.conversationAudioPath ||
      (recordConversationAudio && includeInputAudio ? resolvedPath : undefined);
    const summarySource = finalMessage || responseText;
    const summary = responseText || 'Audio message submitted via voice pipeline.';

    return {
      content: [{ type: 'text', text: summarySource || summary }],
      isError: false,
      _meta: {
        employeeId: effectiveEmployeeId,
        sessionId: createdSessionId ?? undefined,
        provider,
        transcript: result.transcript,
        responseText: result.responseText,
        conversationAudioPath,
        recordConversationAudioRequested: recordConversationAudio,
        includeInputAudioRequested: includeInputAudio,
        inputAudioPath: recordConversationAudio ? resolvedPath : undefined,
        timings: result.timings,
        finalMessage,
        awaitFinalMessage,
        awaitFinalMessageTimedOut: finalTimedOut,
        awaitFinalMessagePartials: finalPartials,
        ...(taskMetadata ? { task: taskMetadata } : {}),
      },
    };
  }

  private resolveReasoningEffort(
    args: { reasoning_effort?: unknown },
    agentConfig?: AgentConfig | null,
    sessionPath?: string
  ): ProviderReasoningEffort | null {
    const explicit = normalizeReasoningEffortInput(args.reasoning_effort);
    if (explicit) {
      return explicit;
    }

    if (sessionPath) {
      const sessionConfig = readSessionConfig(sessionPath);
      const sessionReasoning = normalizeReasoningEffortInput(
        sessionConfig?.reasoningEffortOverride
      );
      if (sessionReasoning) {
        return sessionReasoning;
      }
      // Unmarked custom sessions retain their historical choice. Managed agents
      // inherit current code defaults unless an explicit override was recorded.
      if (
        !Object.prototype.hasOwnProperty.call(sessionConfig ?? {}, 'reasoningEffortOverride') &&
        !(agentConfig as (AgentConfig & { managedSource?: unknown }) | null)?.managedSource
      ) {
        const legacyReasoning = normalizeReasoningEffortInput(
          sessionConfig?.providerSettings?.reasoningEffort
        );
        if (legacyReasoning) return legacyReasoning;
      }
    }

    return normalizeReasoningEffortInput(agentConfig?.providerSettings?.reasoningEffort);
  }

  /**
   * Create a new chat session
   * @param awaitResponse - If true, wait for the LLM response instead of fire-and-forget
   */

  private async configureNewAgentChat(
    options: { notifications?: boolean; require_review?: boolean; participants?: string[] },
    employeeId: string, sessionId: string, sessionPath: string,
    authorMetadata: Record<string, unknown>, context?: ToolExecutionContext
  ): Promise<{ policy?: AgentChatPolicy; error?: CallToolResult }> {
    const sender = authorMetadata.author as { kind?: string; role?: string } | undefined;
    const policy = sender?.kind === 'agent' && sender.role !== 'operator' &&
      !getScheduledTaskOrigin(context) && !getTaskContinuationAuthor(context)
      ? agentChatPolicy(options) : undefined;
    if (policy) {
      await patchSessionConfigFile(path.join(sessionPath, 'session-config.json'), () => ({
        agentChatPolicy: policy, updatedAt: new Date().toISOString(),
      }));
    }
    for (const email of options.participants ?? []) {
      const result = await this.chatHistoryTool.execute({
        action: 'add_participant', employee_id: employeeId, session_id: sessionId, email,
      } as ChatHistoryInput, context);
      if (result.isError) return { error: result };
    }
    return { policy };
  }

  private async createChat(
    args: SendMessageTextInput,
    employeeId: string,
    agentConfig: AgentConfig,
    provider: Provider,
    context?: ToolExecutionContext,
    awaitResponse: boolean = false,
    awaitFinalMessage: boolean = false,
    preferredSessionId?: string,
    focusRequested: boolean = false,
    focusMode: 'text' | 'voice' = 'text'
  ): Promise<CallToolResult> {
    const completionMode: ChatCompletionMode = awaitFinalMessage
      ? 'finalized'
      : awaitResponse
        ? 'response'
        : 'queued';
    const options = args as SendMessageTextInput & {
      notifications?: boolean; require_review?: boolean; participants?: string[];
    };
    let message = args.message;
    const sessionContextValue = typeof args.context === 'string' ? args.context.trim() : '';
    const normalizedSessionContext = sessionContextValue.length > 0 ? sessionContextValue : null;

    const resolvedAgentProviderSettings = resolveAgentProviderSettings(agentConfig);
    const explicitProvider =
      typeof args.provider === 'string'
        ? (normalizeProviderInput(args.provider) as Provider | null)
        : null;
    let providerForSession = (explicitProvider ??
      resolvedAgentProviderSettings.chatProvider ??
      provider) as Provider;
    const explicitModel =
      typeof args.chat_model === 'string' && args.chat_model.trim().length > 0
        ? args.chat_model.trim()
        : null;
    let modelConnectionSource = args.model_connection_source;
    let admittedConnectionSettings: Pick<ProviderModelSettings, 'useModelProxy' | 'chatEndpointId'> | undefined;
    if (explicitModel && !isProviderDefaultModelSelection(explicitModel)) {
      const storage = container.resolve(FileStorageManager);
      try {
        await prepareSelectedUserModelConnection(storage);
        if (hasUserModelConnectionBroker()) {
          const { providerSettings } = await container.resolve(SystemSettingsService).getSettings();
          const useModelProxy = providerSettings?.useModelProxy ?? true;
          const endpointId = useModelProxy ? providerSettings?.chatEndpointId : undefined;
          const route = await discoverExplicitModelRoute(storage, {
            model: explicitModel, provider: explicitProvider ?? undefined, useModelProxy, endpointId,
          });
          const routeProvider = 'provider' in route ? normalizeProviderInput(route.provider) : null;
          const unavailable = async (message: string) => {
            const alternatives = route.availableModels.filter(model => model !== explicitModel);
            const hint = await getModelProxyAvailabilityHint(storage, explicitModel, explicitProvider ?? undefined, useModelProxy);
            return this.createErrorResult(message + hint +
              (alternatives.length ? ` Available models: ${alternatives.join(', ')}.` : ''));
          };
          if (!routeProvider) {
            return unavailable('reason' in route && route.reason === 'ambiguous_provider'
              ? `${explicitModel} is listed for multiple providers. Select a provider explicitly.`
              : `No eligible ${explicitProvider ? `${explicitProvider} ` : ''}account on this employee serves ${explicitModel}.`);
          }
          try {
            const connection = await resolveUserModelConnection(storage, routeProvider, useModelProxy, endpointId, explicitModel, true);
            admittedConnectionSettings = { useModelProxy, ...(useModelProxy ? { chatEndpointId: connection.id } : {}) };
          } catch {
            return unavailable(`No eligible ${routeProvider} connection could be selected for ${explicitModel}.`);
          }
          providerForSession = routeProvider;
          modelConnectionSource = 'device';
        }
      } catch {
        return this.createErrorResult(`Could not verify eligibility for ${explicitModel} on this employee.`);
      }
    }
    const { sessionId, sessionPath } = await this.createNewSession(
      employeeId,
      agentConfig,
      preferredSessionId
    );
    const hints = parseSessionHints((args as {hints?:unknown}).hints);
    if (hints) await installSessionHints(sessionPath, hints);
    this.maybeTransferEmailRelayTargetFromContext(context, sessionId);
    const modelForSession =
      explicitModel ??
      (normalizeProviderInput(resolvedAgentProviderSettings.chatProvider ?? undefined) === providerForSession
        ? resolvedAgentProviderSettings.chatModel ?? agentConfig.providerSettings?.chatModel ?? null
        : null);
    const reasoningEffortForSession = this.resolveReasoningEffort(args, agentConfig);
    const requestReasoningEffort = normalizeReasoningEffortInput(args.reasoning_effort);

    await this.persistSessionContext(
      sessionPath,
      providerForSession,
      modelForSession,
      normalizedSessionContext,
      agentConfig.version ?? null,
      normalizeExplicitToolIds(agentConfig.toolIds),
      reasoningEffortForSession,
      requestReasoningEffort,
      modelConnectionSource,
      admittedConnectionSettings
    );
    await this.persistTaskRuntimeIdentity(sessionPath, context);
    await this.persistTaskRequesterIdentity(sessionPath, context);
    if (this.isAutopilotEnabled(args)) {
      await this.enableAgentMode(sessionId, sessionPath);
      await this.persistSessionProjectPath(sessionPath);
    }

    const attachments = await this.processAttachments(
      args.attachments as AttachmentArg[],
      sessionPath
    );
    const attributedMessage = await this.prepareAttributedMessage(
      message,
      employeeId,
      sessionId,
      sessionPath,
      context
    );
    const authorMetadata = await this.getMessageAuthorMetadata(employeeId, context, sessionId);
    const { policy, error } = await this.configureNewAgentChat(
      options, employeeId, sessionId, sessionPath, authorMetadata, context
    );
    if (error) return error;
    const opening = this.resolveTaskRuntimeIdentity(context);
    const { prompt, imageAttachment } = appendFirstInput(
      opening?.taskId, employeeId, sessionId, candidate => readSessionUserTurnTimestamps(
        candidate && candidate !== sessionId ? this.getSessionPath(employeeId, candidate) : sessionPath
      ).length > 0, entries => {
        const followUps = entries.map(({ id, author, message: body, attachments: files }) => {
          const start = attachments.length;
          attachments.push(...files);
          return { id, author, message: body, attachmentIndexes: files.map((_, i) => start + i + 1) };
        });
        const suffix = followUps.map((entry, i) =>
          '\n\nFollow-up ' + (i + 1) + ' (sender is attribution only):\n' + JSON.stringify(entry)
        ).join('');
        message += suffix;
        const prompt = this.buildCreatePrompt(attributedMessage + suffix, attachments, normalizedSessionContext);
        // Match follow-up delivery: an explicit image_attachment takes precedence over images
        // discovered in the general attachments list. Completion-proof verification creates a new
        // hidden session, so dropping this field here prevents the provider from seeing its proof.
        let imageAttachment: { path: string; mimeType: string } | undefined =
          this.getFirstImageAttachment(attachments);
        if (args.image_attachment?.path) {
          const imagePath = args.image_attachment.path;
          const mimeType =
            args.image_attachment.mime_type ||
            inferMimeTypeFromPath(imagePath) ||
            'application/octet-stream';
          imageAttachment = { path: imagePath, mimeType };
        }

        const attachmentMetadata = this.buildAttachmentMetadata(attachments);
        this.appendConversationEntry(
          sessionPath,
          {
            role: 'user',
            content: message,
            metadata: {
              provider: providerForSession,
              source: this.id,
              ...authorMetadata,
              ...(args.isMarkdown === true ? { isMarkdown: true } : {}),
              ...(args.client_message_id ? { clientMessageId: args.client_message_id } : {}),
              ...getTaskDispatchOriginMetadata(context),
              attachments: attachmentMetadata,
              ...(followUps.length ? { followUps } : {}),
              imageAttachment: imageAttachment
                ? { path: imageAttachment.path, mimeType: imageAttachment.mimeType }
                : undefined,
            },
          },
          {
            employeeId,
            sessionId,
            agentName: agentConfig.name ?? employeeId,
            windowTitle: message,
          }
        );
        return { prompt, imageAttachment };
    });
    this.notifyAgentToAgentMessage(
      employeeId,
      agentConfig.name ?? employeeId,
      sessionId,
      message,
      authorMetadata,
      context,
      true
    );
    // A persisted user turn starts a new response lifecycle even when it reuses
    // a durable task session. Leaving the prior turn's finalized flag set makes
    // respond_to_user reject the new answer and strands the task run in
    // "running" after the provider has actually finished.
    clearFinalizedFlag(sessionId);
    clearClarificationFlag(sessionId);
    // Task metadata enrichment must never block the actual chat dispatch. In particular,
    // task-list hydration can be slow during recovery; persist the user turn first and let
    // provider invocation begin while the existing task/session link resolves concurrently.
    const taskMetadataPromise = this.ensureTaskForNewChatSession({
      sessionId,
      sessionPath,
      agentChatPolicy: policy,
      startedByUserTurn: true,
      employeeId,
      agentConfig,
      agentName: agentConfig.name ?? employeeId,
      title: this.deriveTaskChatTitle(message),
      context,
    }).catch(error => {
      console.warn(`[ChatTool] Failed to link task metadata for session ${sessionId}:`, error);
      return null;
    });
    let taskMetadata: ChatSessionTaskMetadata | null = null;
    void taskMetadataPromise.then(metadata => {
      taskMetadata = metadata;
    });
    const focusResult = await this.maybeFocusSession(employeeId, sessionId, focusRequested, focusMode);
    const spawnedSubsession = this.buildSpawnedSubsessionMetadata(context, employeeId, sessionId);

    if (awaitFinalMessage) {
      const finalization = await this.awaitFinalizedMessage({
        sessionId,
        employeeId,
        sessionPath,
        timeoutMs: this.getAwaitFinalMessageTimeoutMs(
          sessionId,
          context?.timeoutMs,
          this.hasEmailRelayTarget(sessionId),
          context
        ),
        start: async signal => {
          const success = await invokeSession({
            employeeId,
            sessionId,
            query: prompt,
            runtimeGeneratedAttribution: true,
            provider: providerForSession,
            model: modelForSession,
            reasoningEffort: requestReasoningEffort,
            disableTools: context?.metadata?.completionProofVerifier === true,
            requestScopedPublicApiToken: context?.publicApiAccessToken ?? null,
            suppressUserMessageLog: true,
            recordUserMessage: false,
            imageAttachment,
            signal,
          });
          return success;
        },
      });

      const persistedAssistantMessage =
        finalization.finalMessage || finalization.lastAssistantMessage
          ? null
          : await this.waitForPersistedAssistantMessage(
              sessionPath,
              finalization.dispatchTimelineBaseline
            );
      const summaryText = this.resolveAwaitedResponseText({
        finalization,
        persistedAssistantMessage,
      });
      const emailRelayFallbackSent = await this.maybePostEmailRelayFallback({
        sessionId,
        employeeId,
        responseText: summaryText,
        finalMessage: finalization.finalMessage,
        finalMessageSource: finalization.finalMessageSource,
      });
      const emailRelayFinalResponseRequired = this.hasEmailRelayTarget(sessionId);
      const emailRelayFinalResponseDelivered = this.isEmailRelayFinalResponseDelivered({
        finalMessageSource: finalization.finalMessageSource,
        emailRelayFallbackSent,
      });
      const emailRelayFinalResponseMissing =
        emailRelayFinalResponseRequired && !emailRelayFinalResponseDelivered;

      return {
        content: [{ type: 'text', text: summaryText }],
        isError: emailRelayFinalResponseMissing,
        _meta: {
          employeeId,
          sessionId,
          provider: providerForSession,
          attachmentCount: attachments.length,
          completionMode,
          focusRequested: focusResult.requested,
          focusMode,
          focusOpened: focusResult.opened,
          focusDeepLinkUrl: focusResult.deepLinkUrl,
          focusError: focusResult.error,
          ...(spawnedSubsession ? { spawnedSubsession } : {}),
          finalMessage: finalization.finalMessage,
          finalMessageSource: finalization.finalMessageSource,
          emailRelayFallbackSent,
          emailRelayFinalResponseRequired,
          emailRelayFinalResponseDelivered,
          emailRelayFinalResponseMissing,
          awaitFinalMessage: true,
          awaitFinalMessageTimedOut: finalization.timedOut,
          awaitFinalMessagePartials: finalization.partials,
          ...(taskMetadata ? { task: taskMetadata } : {}),
        },
      };
    }

    if (awaitResponse) {
      const finalization = await this.awaitFinalizedMessage({
        sessionId,
        employeeId,
        sessionPath,
        timeoutMs: this.getAwaitFinalMessageTimeoutMs(
          sessionId,
          context?.timeoutMs,
          this.hasEmailRelayTarget(sessionId),
          context
        ),
        start: async signal => {
          const success = await invokeSession({
            employeeId,
            sessionId,
            query: prompt,
            runtimeGeneratedAttribution: true,
            provider: providerForSession,
            model: modelForSession,
            reasoningEffort: requestReasoningEffort,
            disableTools: context?.metadata?.completionProofVerifier === true,
            requestScopedPublicApiToken: context?.publicApiAccessToken ?? null,
            suppressUserMessageLog: true,
            recordUserMessage: false,
            imageAttachment,
            signal,
          });
          return success;
        },
      });
      const persistedAssistantMessage =
        finalization.finalMessage || finalization.lastAssistantMessage
          ? null
          : await this.waitForPersistedAssistantMessage(
              sessionPath,
              finalization.dispatchTimelineBaseline
            );
      const answer = this.resolveAwaitedResponseText({
        finalization,
        persistedAssistantMessage,
      });
      const emailRelayFallbackSent = await this.maybePostEmailRelayFallback({
        sessionId,
        employeeId,
        responseText: answer,
        finalMessage: finalization.finalMessage,
        finalMessageSource: finalization.finalMessageSource,
      });
      const emailRelayFinalResponseRequired = this.hasEmailRelayTarget(sessionId);
      const emailRelayFinalResponseDelivered = this.isEmailRelayFinalResponseDelivered({
        finalMessageSource: finalization.finalMessageSource,
        emailRelayFallbackSent,
      });
      const emailRelayFinalResponseMissing =
        emailRelayFinalResponseRequired && !emailRelayFinalResponseDelivered;

      return {
        content: [{ type: 'text', text: answer }],
        isError: emailRelayFinalResponseMissing,
        _meta: {
          employeeId,
          sessionId,
          provider: providerForSession,
          attachmentCount: attachments.length,
          completionMode,
          focusRequested: focusResult.requested,
          focusMode,
          focusOpened: focusResult.opened,
          focusDeepLinkUrl: focusResult.deepLinkUrl,
          focusError: focusResult.error,
          ...(spawnedSubsession ? { spawnedSubsession } : {}),
          finalMessage: finalization.finalMessage,
          finalMessageSource: finalization.finalMessageSource,
          emailRelayFallbackSent,
          emailRelayFinalResponseRequired,
          emailRelayFinalResponseDelivered,
          emailRelayFinalResponseMissing,
          awaitFinalMessage: true,
          awaitFinalMessageTimedOut: finalization.timedOut,
          awaitFinalMessagePartials: finalization.partials,
          ...(taskMetadata ? { task: taskMetadata } : {}),
        },
      };
    }

    // Queue-only mode
    this.scheduleBackgroundInvocation({
      employeeId,
      sessionId,
      sessionPath,
      prompt,
      provider: providerForSession,
      model: modelForSession,
      reasoningEffort: requestReasoningEffort,
      agentConfig,
      context,
      imageAttachment,
    });

    // Dispatch must not wait on task-list hydration, but immediately available task metadata
    // should still be returned to callers. Give the already-started mapping promise one short
    // event-loop window; a slow or stuck task service remains fully non-blocking.
    if (!taskMetadata) {
      taskMetadata = await Promise.race([
        taskMetadataPromise,
        new Promise<null>(resolve => setTimeout(() => resolve(null), 25)),
      ]);
    }

    const summary = this.buildAsyncSummary(employeeId, sessionId, sessionPath, attachments.length);

    return {
      content: [{ type: 'text', text: summary }],
      isError: false,
      _meta: {
        employeeId,
        sessionId,
        provider,
        attachmentCount: attachments.length,
        completionMode,
        focusRequested: focusResult.requested,
        focusMode,
        focusOpened: focusResult.opened,
        focusDeepLinkUrl: focusResult.deepLinkUrl,
        focusError: focusResult.error,
        ...(spawnedSubsession ? { spawnedSubsession } : {}),
        ...(taskMetadata ? { task: taskMetadata } : {}),
      },
    };
  }

  /**
   * Send follow-up to existing session
   */
  private async sendFollowUp(
    args: SendMessageTextInput,
    employeeId: string,
    sessionId: string,
    agentConfig: AgentConfig,
    provider: Provider,
    context?: ToolExecutionContext,
    awaitFinalMessageOverride: boolean = false,
    awaitResponseOverride?: boolean,
    focusRequested: boolean = false,
    focusMode: 'text' | 'voice' = 'text',
    presentation?: Record<string, unknown>
  ): Promise<CallToolResult> {
    const message = args.message;
    const sessionPath = this.assertSessionExists(employeeId, sessionId);
    const passiveCoordination = this.isPassiveCoordinationMessage(employeeId, sessionId, context);
    const contextTaskRunIdentity = passiveCoordination
      ? null
      : this.resolveTaskRuntimeIdentity(context);
    const taskRunIdentity = contextTaskRunIdentity;
    if (!passiveCoordination) {
      await this.persistTaskRuntimeIdentity(sessionPath, context, taskRunIdentity);
    }
    if (this.isAutopilotEnabled(args)) {
      await this.enableAgentMode(sessionId, sessionPath);
      await this.persistSessionProjectPath(sessionPath);
    }
    const attachments = await this.processAttachments(
      args.attachments as AttachmentArg[],
      sessionPath
    );
    const completionMode = passiveCoordination
      ? 'queued'
      : this.resolveCompletionMode(args, {
          awaitFinalMessageOverride,
          awaitResponseOverride,
        });
    const awaitFinalMessage = completionMode === 'finalized';
    const awaitResponse = completionMode !== 'queued';
    const reasoningEffort = this.resolveReasoningEffort(args, agentConfig, sessionPath);
    const requestReasoningEffort = normalizeReasoningEffortInput(args.reasoning_effort);
    if (requestReasoningEffort) {
      await updateSessionProviderSettings(sessionPath, { reasoningEffort: requestReasoningEffort });
    }
    const explicitModel =
      typeof args.chat_model === 'string' && args.chat_model.trim().length > 0
        ? args.chat_model.trim()
        : null;
    const savedProviderSettings = readSessionConfig(sessionPath)?.providerSettings;
    const model = explicitModel ?? savedProviderSettings?.chatModel ?? agentConfig.providerSettings?.chatModel ?? null;
    const sessionProvider = normalizeProviderInput(
      readSessionConfig(sessionPath)?.providerSettings?.chatProvider
    );
    if (sessionProvider !== provider || explicitModel || args.model_connection_source) {
      await this.persistSessionContext(
        sessionPath,
        provider,
        model,
        null,
        agentConfig.version ?? null,
        normalizeExplicitToolIds(agentConfig.toolIds),
        reasoningEffort,
        undefined,
        args.model_connection_source
      );
    }
    const codexResumeSessionId =
      provider === 'codex'
        ? readCodexNativeSessionId(sessionPath)
        : null;
    // Provider runtimes own their native conversation state. Replaying a synthesized transcript
    // here both duplicates user-visible messages and can grow each follow-up exponentially. A
    // missing provider-native session is an invocation error to diagnose, never a reason to inject
    // an internal history transcript into the user's conversation.
    const authorMetadata = await this.getMessageAuthorMetadata(employeeId, context, sessionId);
    const deliveryMessage = await this.prepareAttributedMessage(
      message,
      employeeId,
      sessionId,
      sessionPath,
      context
    );
    const nativeMessage = this.buildNativeFollowUpPrompt(deliveryMessage, attachments);

    // Process image attachment if provided explicitly, otherwise use the first image attachment.
    let imageAttachment: { path: string; mimeType: string } | undefined =
      this.getFirstImageAttachment(attachments);
    if (args.image_attachment?.path) {
      const imagePath = args.image_attachment.path;
      const mimeType =
        args.image_attachment.mime_type ||
        inferMimeTypeFromPath(imagePath) ||
        'application/octet-stream';
      imageAttachment = { path: imagePath, mimeType };
    }

    const attachmentMetadata = this.buildAttachmentMetadata(attachments);
    const deliveryId = args.client_message_id?.trim() || randomUUID();
    await container.resolve(ChatHistoryService).logUserMessage(sessionId, employeeId, {
      content: message,
      timestamp: new Date(),
      metadata: {
        provider,
        source: this.id,
        excludeFromLLM: false,
        ...authorMetadata,
        ...(args.isMarkdown === true ? { isMarkdown: true } : {}),
        clientMessageId: deliveryId,
        ...(passiveCoordination ? {} : getTaskDispatchOriginMetadata(context)),
        attachments: attachmentMetadata,
        imageAttachment: imageAttachment
          ? { path: imageAttachment.path, mimeType: imageAttachment.mimeType }
          : undefined,
        ...presentation,
      },
    });
    void this.publishChatStreamSnapshot({
      sessionPath,
      employeeId,
      sessionId,
      agentName: agentConfig.name ?? employeeId,
      windowTitle: message,
    });
    this.notifyAgentToAgentMessage(
      employeeId,
      agentConfig.name ?? employeeId,
      sessionId,
      message,
      authorMetadata,
      context
    );
    if (!passiveCoordination) {
      clearFinalizedFlag(sessionId);
      clearClarificationFlag(sessionId);
    }
    const focusResult = await this.maybeFocusSession(employeeId, sessionId, focusRequested, focusMode);
    const activeProviderOwnsSession = hasProviderInvocationOwnerForSession(sessionId);
    const pendingMessages = container.resolve(PendingUserMessageService);
    const scheduledOrigin = getScheduledTaskOrigin(context);
    // A pre-seeded task chat can have timeline entries before its first native
    // turn. Codex has no rollout cursor yet, so start that turn with the actual
    // task instruction instead of waking a mailbox the provider must steer later.
    const startsScheduledCodexThread =
      provider === 'codex' &&
      !codexResumeSessionId &&
      !activeProviderOwnsSession &&
      args.create_session_id?.trim() === sessionId &&
      scheduledOrigin?.sessionId === sessionId &&
      scheduledOrigin.employeeId === employeeId &&
      scheduledOrigin.taskId === taskRunIdentity?.taskId &&
      pendingMessages.peekNativeUserEntries(sessionId).length === 0;
    const useDurableMailbox =
      passiveCoordination ||
      (!startsScheduledCodexThread && context?.metadata?.completionProofVerifier !== true);
    const prompt = useDurableMailbox ? NATIVE_MAILBOX_CONTINUATION_PROMPT : nativeMessage;
    if (activeProviderOwnsSession || useDurableMailbox) {
      pendingMessages.queue(sessionId, nativeMessage, {
        displayMessage: message,
        source: passiveCoordination ? 'agent_coordination' : 'send_message_follow_up',
        idempotencyKey: deliveryId,
      });
      console.log(
        `⏱️ [ChatTool] Routed follow-up into active provider session ${sessionId} (${message.length} chars)`
      );
    }
    // True when the message sits in the target's durable mailbox, so an expired wait below is
    // a missing reply, never a lost message.
    const savedForTarget = activeProviderOwnsSession || useDurableMailbox;

    if (awaitFinalMessage) {
      const finalization = await this.awaitFinalizedMessage({
        sessionId,
        employeeId,
        sessionPath,
        timeoutMs: this.getAwaitFinalMessageTimeoutMs(
          sessionId,
          context?.timeoutMs,
          this.hasEmailRelayTarget(sessionId),
          context
        ),
        start: async signal => {
          if (activeProviderOwnsSession) {
            return true;
          }
          const success = await invokeSession({
            employeeId,
            sessionId,
            query: prompt,
            runtimeGeneratedAttribution: true,
            provider,
            model,
            reasoningEffort: requestReasoningEffort,
            disableTools: context?.metadata?.completionProofVerifier === true,
            requestScopedPublicApiToken: context?.publicApiAccessToken ?? null,
            suppressUserMessageLog: true,
            recordUserMessage: false,
            imageAttachment,
            codexResumeSessionId,

            taskRunIdentity: taskRunIdentity ?? undefined,
            signal,
          });
          return success;
        },
      });

      const persistedAssistantMessage =
        finalization.finalMessage || finalization.lastAssistantMessage
          ? null
          : await this.waitForPersistedAssistantMessage(
              sessionPath,
              finalization.dispatchTimelineBaseline
            );
      const summaryText = this.resolveAwaitedResponseText({
        finalization,
        persistedAssistantMessage,
      });
      const emailRelayFallbackSent = await this.maybePostEmailRelayFallback({
        sessionId,
        employeeId,
        responseText: summaryText,
        finalMessage: finalization.finalMessage,
        finalMessageSource: finalization.finalMessageSource,
      });
      const emailRelayFinalResponseRequired = this.hasEmailRelayTarget(sessionId);
      const emailRelayFinalResponseDelivered = this.isEmailRelayFinalResponseDelivered({
        finalMessageSource: finalization.finalMessageSource,
        emailRelayFallbackSent,
      });
      const emailRelayFinalResponseMissing =
        emailRelayFinalResponseRequired && !emailRelayFinalResponseDelivered;

      return {
        content: [
          { type: 'text', text: this.describeExpiredWait(sessionId, summaryText, savedForTarget) },
        ],
        isError: emailRelayFinalResponseMissing,
        _meta: {
          employeeId,
          sessionId,
          provider,
          attachmentCount: attachments.length,
          saved: savedForTarget,
          focusRequested: focusResult.requested,
          focusMode,
          focusOpened: focusResult.opened,
          focusDeepLinkUrl: focusResult.deepLinkUrl,
          focusError: focusResult.error,
          finalMessage: finalization.finalMessage,
          finalMessageSource: finalization.finalMessageSource,
          emailRelayFallbackSent,
          emailRelayFinalResponseRequired,
          emailRelayFinalResponseDelivered,
          emailRelayFinalResponseMissing,
          awaitFinalMessage: true,
          awaitFinalMessageTimedOut: finalization.timedOut,
          awaitFinalMessagePartials: finalization.partials,
        },
      };
    }

    if (!awaitResponse) {
      let wakeRequested = false;
      const reportScope = getEmployeeReportScope(context);
      const acceptedReport = reportScope
        ? isAcceptedEmployeeReport(
            context,
            await container.resolve(TaskService).getTaskForExecution(reportScope.taskId),
            employeeId,
            sessionId
          )
        : false;
      if (
        passiveCoordination &&
        !acceptedReport &&
        (!isEmployeeReportContext(context) || shouldWakeForEmployeeReport(context)) &&
        context?.metadata?.completionProofFollowUp !== true
      ) {
        // Use the durable dispatcher, including its Stop and native-owner guards,
        // rather than treating an accepted agent message as permanently passive.
        const dispatcher = getFollowUpDispatcher();
        const record = await dispatcher.prepare({
          employeeId,
          sessionId,
          sessionPath,
          messageId: deliveryId,
          userInitiated: false,
        });
        await dispatcher.ready(record);
        // The mailbox entry and this ready wake record are the delivery boundary. Starting an
        // idle provider waits for its first stream event (30s limit, routinely reached on a
        // busy device), so a queued send never waits for it. The dispatcher retries a start
        // that fails; the message stays in the mailbox either way.
        wakeRequested = true;
        void dispatcher.dispatch(record).catch(error => {
          console.warn('[ChatTool] Coordination follow-up remains durably pending', error);
        });
      }
      if (!passiveCoordination && !activeProviderOwnsSession) {
        this.scheduleBackgroundInvocation({
          employeeId,
          sessionId,
          sessionPath,
          prompt,
          provider,
          model,
          agentConfig,
          context,
          taskRunIdentity,
          imageAttachment,
          reasoningEffort: requestReasoningEffort,
          codexResumeSessionId,

        });
      }

      return {
        content: [
          {
            type: 'text',
            text: passiveCoordination
              ? activeProviderOwnsSession
                ? `Message saved for session ${sessionId}. The chat is running and reads it at its next step. This send did not wait for a reply: do not send it again; read the chat later with p1_chat action="get".`
                : wakeRequested
                  ? `Message saved for session ${sessionId}. The chat was idle and is being woken in the background. This send did not wait for it: do not send it again; read the chat later with p1_chat action="get".`
                  : `Message saved for session ${sessionId} without waking it. The chat reads it when it next continues; do not send it again.`
              : this.buildQueuedFollowUpSummary(sessionId, message, attachments.length),
          },
        ],
        isError: false,
        _meta: {
          employeeId,
          sessionId,
          provider,
          attachmentCount: attachments.length,
          awaitResponse: false,
          completionMode,
          queued: true,
          saved: true,
          wakeRequested,
          routedToActiveProvider: activeProviderOwnsSession,
          focusRequested: focusResult.requested,
          focusMode,
          focusOpened: focusResult.opened,
          focusDeepLinkUrl: focusResult.deepLinkUrl,
          focusError: focusResult.error,
        },
      };
    }

    const finalization = await this.awaitFinalizedMessage({
      sessionId,
      employeeId,
      sessionPath,
      timeoutMs: this.getAwaitFinalMessageTimeoutMs(
        sessionId,
        context?.timeoutMs,
        this.hasEmailRelayTarget(sessionId),
        context
      ),
      start: async signal => {
        if (activeProviderOwnsSession) {
          return true;
        }
        const success = await invokeSession({
          employeeId,
          sessionId,
          query: prompt,
          runtimeGeneratedAttribution: true,
          provider,
          model,
          reasoningEffort: requestReasoningEffort,
          disableTools: context?.metadata?.completionProofVerifier === true,
          requestScopedPublicApiToken: context?.publicApiAccessToken ?? null,
          suppressUserMessageLog: true,
          recordUserMessage: false,
          imageAttachment,
          codexResumeSessionId,

          taskRunIdentity: taskRunIdentity ?? undefined,
          signal,
        });
        return success;
      },
    });
    const persistedAssistantMessage =
      finalization.finalMessage || finalization.lastAssistantMessage
        ? null
        : await this.waitForPersistedAssistantMessage(
            sessionPath,
            finalization.dispatchTimelineBaseline
          );
    const answer = this.resolveAwaitedResponseText({
      finalization,
      persistedAssistantMessage,
    });
    const emailRelayFallbackSent = await this.maybePostEmailRelayFallback({
      sessionId,
      employeeId,
      responseText: answer,
      finalMessage: finalization.finalMessage,
      finalMessageSource: finalization.finalMessageSource,
    });
    const emailRelayFinalResponseRequired = this.hasEmailRelayTarget(sessionId);
    const emailRelayFinalResponseDelivered = this.isEmailRelayFinalResponseDelivered({
      finalMessageSource: finalization.finalMessageSource,
      emailRelayFallbackSent,
    });
    const emailRelayFinalResponseMissing =
      emailRelayFinalResponseRequired && !emailRelayFinalResponseDelivered;

    const summary = this.buildFollowUpSummary(
      sessionId,
      message,
      this.describeExpiredWait(sessionId, answer, savedForTarget),
      attachments
    );

    return {
      content: [{ type: 'text', text: summary }],
      isError: emailRelayFinalResponseMissing,
      _meta: {
        employeeId,
        sessionId,
        provider,
        attachmentCount: attachments.length,
        completionMode,
        saved: savedForTarget,
        focusRequested: focusResult.requested,
        focusMode,
        focusOpened: focusResult.opened,
        focusDeepLinkUrl: focusResult.deepLinkUrl,
        focusError: focusResult.error,
        finalMessage: finalization.finalMessage,
        finalMessageSource: finalization.finalMessageSource,
        emailRelayFallbackSent,
        emailRelayFinalResponseRequired,
        emailRelayFinalResponseDelivered,
        emailRelayFinalResponseMissing,
        awaitFinalMessage: true,
        awaitFinalMessageTimedOut: finalization.timedOut,
        awaitFinalMessagePartials: finalization.partials,
      },
    };
  }

  private async maybeFocusSession(
    employeeId: string,
    sessionId: string,
    focusRequested: boolean,
    mode: 'text' | 'voice' = 'text'
  ): Promise<{ requested: boolean; opened: boolean; deepLinkUrl?: string; error?: string }> {
    if (!focusRequested) {
      return { requested: false, opened: false };
    }

    let desktopService: any;
    try {
      desktopService = container.resolve('DesktopService' as any);
    } catch {
      try {
        const { DesktopService } = await import('../../../../core/desktop-automation-service');
        desktopService = container.resolve(DesktopService);
      } catch {
        desktopService = undefined;
      }
    }

    const result = await openChatSessionDeepLink({
      desktopService,
      employeeId,
      sessionId,
      focusRequested: true,
      mode,
      skipIntroPhrase: true,
    });
    if (!result.opened) {
      console.warn('⚠️ [ChatTool] Failed to focus/open chat session deep link:', {
        employeeId,
        sessionId,
        error: result.error ?? 'unknown',
      });
    }

    return {
      requested: result.requested,
      opened: result.opened,
      deepLinkUrl: result.deepLinkUrl ?? undefined,
      error: result.error,
    };
  }

  private getAwaitFinalMessageTimeoutMs(
    sessionId: string,
    contextTimeoutMs?: number,
    disableTimeout?: boolean,
    context?: ToolExecutionContext
  ): number | null {
    if (disableTimeout) {
      return null;
    }

    const isTaskSession =
      sessionId.startsWith('task-') ||
      (context?.metadata &&
        typeof context.metadata === 'object' &&
        typeof (context.metadata as Record<string, unknown>).taskId === 'string' &&
        ((context.metadata as Record<string, unknown>).taskId as string).trim().length > 0);
    const defaultTimeoutMs = isTaskSession ? 12 * 60 * 1000 : 5 * 60 * 1000;
    const maxTimeoutMs = isTaskSession ? 60 * 60 * 1000 : defaultTimeoutMs;

    if (typeof contextTimeoutMs === 'number' && Number.isFinite(contextTimeoutMs)) {
      const normalized = Math.trunc(contextTimeoutMs);
      // Keep a sane lower bound so very small node budgets do not immediately fail,
      // and cap task overrides to a larger but still-bounded ceiling.
      if (normalized > 0) {
        return Math.max(30_000, Math.min(normalized, maxTimeoutMs));
      }
    }

    // Scheduled task sessions are typically multi-step and need more time to finalize.
    return defaultTimeoutMs;
  }

  private shouldDeferAwaitFinalTimeoutForPendingApproval(sessionId: string): boolean {
    try {
      return getActiveProviderInvocations(true).some(
        invocation =>
          invocation.sessionId === sessionId &&
          invocation.status === 'active' &&
          invocation.hasPendingApproval === true
      );
    } catch {
      return false;
    }
  }

  private hasActiveProviderInvocation(sessionId: string): boolean {
    try {
      return getActiveProviderInvocations(true).some(
        invocation => invocation.sessionId === sessionId && invocation.status === 'active'
      );
    } catch {
      return isSessionActive(sessionId);
    }
  }

  private resolveAwaitedResponseText(options: {
    finalization: {
      finalMessage?: string;
      lastAssistantMessage?: string;
      finalMessageSource?: string;
    };
    persistedAssistantMessage?: string | null;
  }): string {
    return (
      options.finalization.finalMessage ||
      options.finalization.lastAssistantMessage ||
      options.persistedAssistantMessage ||
      AWAIT_FINAL_MESSAGE_TIMEOUT_TEXT
    );
  }

  /**
   * A wait that ended without a reply is not a delivery failure. Say what is true so the
   * sender reads the chat later instead of sending the message a second time. The original
   * line is kept last: task result handling recognises it.
   */
  private describeExpiredWait(sessionId: string, text: string, saved: boolean): string {
    if (text !== AWAIT_FINAL_MESSAGE_TIMEOUT_TEXT || !saved) {
      return text;
    }
    return [
      `No reply yet from session ${sessionId}. The message was saved for that chat and it has not responded within the wait. This is not a delivery failure: do not send it again; read the chat later with p1_chat action="get".`,
      '',
      AWAIT_FINAL_MESSAGE_TIMEOUT_TEXT,
    ].join('\n');
  }

  private getEmailRelayService(): TaskEmailRelayService | null {
    try {
      return container.resolve(TaskEmailRelayService);
    } catch {
      return null;
    }
  }

  private hasEmailRelayTarget(sessionId: string): boolean {
    const emailRelayService = this.getEmailRelayService();
    return Boolean(emailRelayService?.getSessionRelayTarget(sessionId));
  }

  private isEmailRelayFinalResponseDelivered(options: {
    finalMessageSource?: string;
    emailRelayFallbackSent?: boolean;
  }): boolean {
    const finalMessageSource =
      typeof options.finalMessageSource === 'string' ? options.finalMessageSource.trim() : '';
    return (
      options.emailRelayFallbackSent === true ||
      finalMessageSource === 'respond_to_user' ||
      finalMessageSource === 'email_relay_fallback'
    );
  }

  private maybeTransferEmailRelayTargetFromContext(
    context: ToolExecutionContext | undefined,
    targetSessionId: string
  ): void {
    const sourceSessionId = this.resolveSessionId(undefined, context);
    if (!sourceSessionId || sourceSessionId === targetSessionId) {
      return;
    }

    const emailRelayService = this.getEmailRelayService();
    if (!emailRelayService?.getSessionRelayTarget(sourceSessionId)) {
      return;
    }
    if (emailRelayService.getSessionRelayTarget(targetSessionId)) {
      return;
    }

    emailRelayService.transferSessionRelayTarget(sourceSessionId, targetSessionId);
  }

  private async maybePostEmailRelayFallback(options: {
    sessionId: string;
    employeeId: string;
    responseText: string;
    finalMessage?: string;
    finalMessageSource?: string;
  }): Promise<boolean> {
    const responseText = options.responseText.trim();
    const finalMessage =
      typeof options.finalMessage === 'string' ? options.finalMessage.trim() : '';
    const finalMessageSource =
      typeof options.finalMessageSource === 'string' ? options.finalMessageSource.trim() : '';
    console.log(
      `[ChatTool] maybePostEmailRelayFallback session=${options.sessionId} finalMessagePresent=${finalMessage.length > 0} finalMessageSource=${finalMessageSource || 'none'} responseTextPresent=${responseText.length > 0}`
    );
    const isProgressOnlyFallbackText = isLikelyProgressOnlyEmailRelayText(responseText);
    const isRawStatusErrorFallbackText = isRawStatusErrorEmailRelayText(responseText);
    if (
      !responseText ||
      responseText === AWAIT_FINAL_MESSAGE_TIMEOUT_TEXT ||
      isProgressOnlyFallbackText ||
      isRawStatusErrorFallbackText ||
      (finalMessage && finalMessageSource === 'respond_to_user')
    ) {
      if (responseText && isProgressOnlyFallbackText) {
        console.log(
          `[ChatTool] Skipping email relay fallback for progress-only assistant text session=${options.sessionId}`
        );
      } else if (responseText && isRawStatusErrorFallbackText) {
        console.log(
          `[ChatTool] Skipping email relay fallback for raw status error text session=${options.sessionId}`
        );
      }
      return false;
    }

    const emailRelayService = this.getEmailRelayService();
    if (!emailRelayService?.getSessionRelayTarget(options.sessionId)) {
      return false;
    }

    const agent = (await this.agentService.getAgent(options.employeeId).catch(() => null)) as {
      name?: string;
      examplePhrases?: Array<string | { phrase?: string | null } | null>;
    } | null;
    const workspaceLink = await emailRelayService
      .createDeviceLink(options.employeeId)
      .catch(() => null);
    const auditLink = await emailRelayService
      .createAuditLink(options.employeeId, options.sessionId, { workspaceUrl: workspaceLink })
      .catch(() => null);
    const result = await emailRelayService.postSessionMessage(options.sessionId, responseText, {
      agentName: agent?.name ?? options.employeeId,
      workspaceLink,
      auditLink,
    });

    if (!result.sent) {
      console.warn(
        `[ChatTool] Email relay fallback failed for session ${options.sessionId}: ${result.reason}${result.error ? ` (${result.error})` : ''}`
      );
      return false;
    }

    markSessionAsFinalized(options.sessionId);
    emitEventToSession(options.sessionId, {
      type: 'session_finalized',
      finalMessage: responseText,
      finalMessageSource: 'email_relay_fallback',
      summary: responseText,
      timestamp: new Date().toISOString(),
    });
    console.log(
      `[ChatTool] Posted email relay fallback from assistant text for session ${options.sessionId}`
    );
    return true;
  }

  private resolveCompletionMode(
    args: {
      completion_mode?: unknown;
      await_final_message?: boolean;
      await_response?: boolean;
    },
    overrides?: {
      awaitFinalMessageOverride?: boolean;
      awaitResponseOverride?: boolean;
    }
  ): ChatCompletionMode {
    if (overrides?.awaitFinalMessageOverride) {
      return 'finalized';
    }

    if (typeof overrides?.awaitResponseOverride === 'boolean') {
      return overrides.awaitResponseOverride ? 'response' : 'queued';
    }

    const explicitCompletionMode = normalizeCompletionMode(
      (args as { completion_mode?: unknown }).completion_mode
    );
    if (explicitCompletionMode) {
      return explicitCompletionMode;
    }

    const awaitFinalMessage =
      typeof (args as { await_final_message?: unknown }).await_final_message === 'boolean'
        ? (args as { await_final_message?: boolean }).await_final_message
        : undefined;
    if (typeof awaitFinalMessage === 'boolean') {
      return awaitFinalMessage ? 'finalized' : 'queued';
    }

    const awaitResponse =
      typeof (args as { await_response?: unknown }).await_response === 'boolean'
        ? (args as { await_response?: boolean }).await_response
        : undefined;
    if (awaitResponse === false) {
      return 'queued';
    }

    return 'response';
  }

  private async awaitFinalizedMessage(options: {
    sessionId: string;
    employeeId: string;
    sessionPath?: string;
    timeoutMs: number | null;
    start: (signal: AbortSignal) => Promise<boolean> | boolean;
  }): Promise<AwaitFinalizedMessageResult> {
    // A follow-up must only be finalized by output produced for this dispatch. Capture the
    // bounded timeline cursor before invoking the provider so polling cannot reuse an old
    // assistant checkpoint when there is temporarily no active provider owner.
    const dispatchTimelineBaseline = this.captureDispatchTimelineBaseline(options.sessionPath);
    const timelineManifestPath = options.sessionPath
      ? path.join(options.sessionPath, 'timeline', 'manifest.json')
      : null;
    const getTimelineManifestFingerprint = async (): Promise<string | null> => {
      if (!timelineManifestPath) {
        return null;
      }
      try {
        const stat = await fs.promises.stat(timelineManifestPath);
        const mtimeMs =
          typeof stat.mtimeMs === 'number' ? stat.mtimeMs : (stat.mtime?.getTime?.() ?? -1);
        return `${mtimeMs}:${typeof stat.size === 'number' ? stat.size : -1}`;
      } catch {
        return null;
      }
    };
    let lastTimelineManifestFingerprint = await getTimelineManifestFingerprint();
    let lastTimelineReadAtMs = Date.now();
    const partials: FinalMessagePartial[] = [];
    let finalMessage: string | undefined;
    let lastAssistantMessage: string | undefined;
    let finalMessageSource: string | undefined;
    let timedOut = false;

    let resolveFinal: (() => void) | null = null;
    const finalPromise = new Promise<void>(resolve => {
      resolveFinal = resolve;
    });
    let settleTimeoutId: NodeJS.Timeout | null = null;
    let timelinePollIntervalId: NodeJS.Timeout | null = null;
    let deferredStopMessage: string | undefined;
    const startAbortController = new AbortController();

    const tryResolveFromAssistantMessage = async () => {
      if (finalMessage || !lastAssistantMessage) {
        return false;
      }
      if (this.hasActiveProviderInvocation(options.sessionId)) {
        return false;
      }
      finalMessage = lastAssistantMessage;
      finalMessageSource = 'assistant_message';
      resolveFinal?.();
      return true;
    };

    const tryResolveFromTimeline = async (forceRead = false) => {
      if (finalMessage || !options.sessionPath) {
        return false;
      }
      if (this.hasActiveProviderInvocation(options.sessionId)) {
        return false;
      }
      const now = Date.now();
      const manifestFingerprint = await getTimelineManifestFingerprint();
      const manifestChanged = manifestFingerprint !== lastTimelineManifestFingerprint;
      if (
        !forceRead &&
        !manifestChanged &&
        now - lastTimelineReadAtMs < FINAL_MESSAGE_TIMELINE_FORCED_READ_INTERVAL_MS
      ) {
        return false;
      }
      lastTimelineManifestFingerprint = manifestFingerprint;
      lastTimelineReadAtMs = now;
      // A durable audited conversational handoff ends this turn regardless of
      // unfinished work. Recover it across generations without accepting plain prose.
      let auditedReply = false;
      let timelineAssistantMessage = this.getLatestAssistantMessage(
        options.sessionPath,
        dispatchTimelineBaseline,
        metadata => {
          auditedReply = metadata?.fromRespondToUserTool === true;
        }
      );
      if (auditedReply && timelineAssistantMessage) {
        finalMessage = timelineAssistantMessage;
        finalMessageSource = 'respond_to_user';
        resolveFinal?.();
        return true;
      }
      if (!timelineAssistantMessage) {
        const persistedHistory = loadConversationHistory({
          employeeId: options.employeeId,
          sessionId: options.sessionId,
          limit: 20,
        });
        for (let index = persistedHistory.length - 1; index >= 0; index -= 1) {
          const entry = persistedHistory[index];
          const entryTimestampMs =
            typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : Number.NaN;
          if (
            entry.role === 'assistant' &&
            typeof entry.content === 'string' &&
            entry.content.trim() &&
            Number.isFinite(entryTimestampMs) &&
            entryTimestampMs >= dispatchTimelineBaseline.capturedAtMs
          ) {
            timelineAssistantMessage = entry.content.trim();
            break;
          }
        }
      }
      if (!timelineAssistantMessage) {
        return false;
      }
      lastAssistantMessage = timelineAssistantMessage;
      finalMessage = timelineAssistantMessage;
      finalMessageSource = 'assistant_message';
      resolveFinal?.();
      return true;
    };

    const scheduleAssistantMessageSettleCheck = (delayMs: number = 250) => {
      if (settleTimeoutId) {
        clearTimeout(settleTimeoutId);
      }
      settleTimeoutId = setTimeout(async () => {
        settleTimeoutId = null;
        if (await tryResolveFromAssistantMessage()) {
          return;
        }
        if (await tryResolveFromTimeline(true)) {
          return;
        }
        if (lastAssistantMessage && deferredStopMessage) {
          finalMessage = lastAssistantMessage;
          finalMessageSource = 'assistant_message';
          resolveFinal?.();
          return;
        }
        if (!finalMessage && !lastAssistantMessage && deferredStopMessage) {
          lastAssistantMessage = deferredStopMessage;
          resolveFinal?.();
        }
      }, delayMs);
    };

    let releaseTimelineWatch = null as (() => void) | null;
    const startTimelinePolling = () => {
      if (timelinePollIntervalId) {
        clearInterval(timelinePollIntervalId);
        releaseTimelineWatch?.();
        releaseTimelineWatch = null;
      }
      releaseTimelineWatch?.();
      let resolving = false;
      const attempt = () => {
        if (finalMessage || resolving) return;
        resolving = true;
        void (async () => {
          try {
            if (await tryResolveFromAssistantMessage()) return;
            await tryResolveFromTimeline();
          } finally {
            resolving = false;
          }
        })();
      };
      const watchedPath = options.sessionPath ? path.resolve(options.sessionPath) : null;
      releaseTimelineWatch = watchedPath
        ? subscribeToSessionTimelineChanges(changed => {
            if (path.resolve(changed) === watchedPath) attempt();
          })
        : null;
      timelinePollIntervalId = setInterval(attempt, FINAL_MESSAGE_TIMELINE_POLL_INTERVAL_MS);
    };

    const subscriber = (
      sessionId: string,
      _employeeId: string | undefined,
      event: Record<string, unknown>
    ) => {
      if (sessionId !== options.sessionId) return;
      const type = typeof event.type === 'string' ? event.type : '';
      if (!type) return;

      if (type === 'session_finalized') {
        finalMessage =
          typeof (event as { finalMessage?: string }).finalMessage === 'string'
            ? (event as { finalMessage?: string }).finalMessage
            : undefined;
        finalMessageSource =
          typeof (event as { finalMessageSource?: string }).finalMessageSource === 'string'
            ? (event as { finalMessageSource?: string }).finalMessageSource
            : finalMessageSource;
        if (finalMessage) {
          resolveFinal?.();
          return;
        }
        if (lastAssistantMessage) {
          scheduleAssistantMessageSettleCheck();
          return;
        }
        // Some providers now auto-finalize direct responses before the visible
        // assistant message has propagated through the session event stream or
        // landed on disk. Give those message surfaces a short grace period.
        scheduleAssistantMessageSettleCheck(1_000);
        return;
      }

      if (
        type === 'session_stop' ||
        type === 'provider_error' ||
        type === 'provider_quota_exceeded'
      ) {
        const eventMessage =
          typeof (event as { message?: string }).message === 'string'
            ? (event as { message?: string }).message
            : typeof (event as { error?: string }).error === 'string'
              ? (event as { error?: string }).error
              : typeof (event as { reason?: string }).reason === 'string'
                ? (event as { reason?: string }).reason
                : undefined;
        if (!finalMessage && !lastAssistantMessage && eventMessage) {
          deferredStopMessage = eventMessage;
        }
        if (finalMessage) {
          resolveFinal?.();
          return;
        }
        if (lastAssistantMessage) {
          scheduleAssistantMessageSettleCheck();
          return;
        }
        // Some providers emit session_stop just before the final assistant message is
        // persisted. Give the timeline a short grace period before falling back to the
        // stop/error text.
        scheduleAssistantMessageSettleCheck(1_000);
        return;
      }

      if (type === 'message_added') {
        const message = (
          event as {
            message?: { role?: string; content?: string; metadata?: Record<string, unknown> };
          }
        ).message;
        if (message?.role === 'assistant' && typeof message.content === 'string') {
          lastAssistantMessage = message.content;
          if (message.metadata?.fromRespondToUserTool === true) {
            finalMessage = message.content;
            finalMessageSource = 'respond_to_user';
            resolveFinal?.();
            return;
          }
          scheduleAssistantMessageSettleCheck();
        }
      }

      if (type === 'text_delta' || type === 'message_start' || type === 'message_added') {
        const text =
          typeof (event as { text?: string }).text === 'string'
            ? (event as { text?: string }).text
            : typeof (event as { delta?: string }).delta === 'string'
              ? (event as { delta?: string }).delta
              : typeof (event as { chunk?: string }).chunk === 'string'
                ? (event as { chunk?: string }).chunk
                : undefined;
        if (text) {
          partials.push({ type, text, timestamp: new Date().toISOString() });
        }
      }
    };

    subscribeToGlobalSessionEvents(subscriber);

    let timeoutId: NodeJS.Timeout | null = null;
    const armTimeout = () => {
      if (options.timeoutMs === null) {
        return;
      }
      timeoutId = setTimeout(async () => {
        // When a run is paused waiting on tool approval, keep waiting instead of
        // timing out the await_final_message flow.
        if (this.shouldDeferAwaitFinalTimeoutForPendingApproval(options.sessionId)) {
          armTimeout();
          return;
        }
        if (await tryResolveFromAssistantMessage()) {
          return;
        }
        if (await tryResolveFromTimeline(true)) {
          return;
        }
        timedOut = true;
        // A timeout must also release a fetch that is still waiting for the internal provider
        // route to produce response headers. Otherwise the task remains pending even though its
        // finalization timer has fired, and the provider may launch later as an unowned orphan.
        startAbortController.abort();
        resolveFinal?.();
      }, options.timeoutMs);
    };
    armTimeout();
    startTimelinePolling();

    let started = false;
    try {
      started = await Promise.resolve(options.start(startAbortController.signal));
    } catch (error) {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      unsubscribeFromGlobalSessionEvents(subscriber);
      throw error;
    }

    if (!started) {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      unsubscribeFromGlobalSessionEvents(subscriber);
      if (timelinePollIntervalId) {
        clearInterval(timelinePollIntervalId);
        releaseTimelineWatch?.();
        releaseTimelineWatch = null;
      }
      return {
        finalMessage,
        lastAssistantMessage,
        finalMessageSource,
        partials,
        timedOut: true,
        dispatchTimelineBaseline,
      };
    }

    // The provider may persist its response synchronously during startup without emitting a
    // process-local session event. Read once after startup, then rely on events/manifest changes
    // and the bounded fallback poll instead of repeatedly reopening unchanged timeline chunks.
    await tryResolveFromTimeline(true);

    await finalPromise;

    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    if (settleTimeoutId) {
      clearTimeout(settleTimeoutId);
    }
    if (timelinePollIntervalId) {
      clearInterval(timelinePollIntervalId);
        releaseTimelineWatch?.();
        releaseTimelineWatch = null;
    }
    unsubscribeFromGlobalSessionEvents(subscriber);

    return {
      finalMessage,
      lastAssistantMessage,
      finalMessageSource,
      partials,
      timedOut,
      dispatchTimelineBaseline,
    };
  }

  private async getSystemChatProvider(): Promise<Provider | null> {
    try {
      const settingsService = container.resolve(SystemSettingsService);
      const settings = await settingsService.getSettings();
      return normalizeProviderInput(settings.providerSettings?.chatProvider ?? undefined) ?? null;
    } catch {
      return null;
    }
  }

  private async resolveChatProvider(options: {
    requestedProvider?: unknown;
    agentConfig?: AgentConfig | null;
    sessionPath?: string | null;
  }): Promise<Provider | null> {
    const requestedProvider =
      typeof options.requestedProvider === 'string' && options.requestedProvider.trim().length > 0
        ? normalizeProviderInput(options.requestedProvider.trim())
        : null;
    const sessionProvider = options.sessionPath
      ? normalizeProviderInput(
          readSessionConfig(options.sessionPath)?.providerSettings?.chatProvider
        )
      : null;
    const resolvedAgentProviderSettings = resolveAgentProviderSettings(options.agentConfig);
    const agentProvider = normalizeProviderInput(
      resolvedAgentProviderSettings.chatProvider ?? undefined
    );
    return requestedProvider ?? sessionProvider ?? agentProvider ?? (await this.getSystemChatProvider());
  }


  /**
   * View chat history
   */
  private async viewChat(args: ViewInput, context?: ToolExecutionContext): Promise<CallToolResult> {
    const employeeId = this.resolveEmployeeId(args.employee_id, context);
    if (!employeeId) {
      return this.createErrorResult('Agent ID is required to view chat history.');
    }

    const sessionId = this.resolveSessionId(args.session_id, context);
    if (!sessionId) {
      return this.createErrorResult('Session ID is required to view chat history.');
    }

    const resolvedSession = this.resolveExistingSession(employeeId, sessionId);
    const limit =
      typeof args.limit === 'number' && Number.isFinite(args.limit)
        ? Math.min(Math.max(Math.trunc(args.limit), 1), 200)
        : 20;
    const resolvedEmployeeId = resolvedSession?.employeeId ?? employeeId;
    let history = resolvedSession ? loadConversationHistory({ employeeId: resolvedEmployeeId, sessionId, limit }) : [];
    let nativeHistoryContext: { hasOlderMessages?: boolean; nextMessageCursor?: string } | undefined;
    if (!history.length && context?.employeeId === resolvedEmployeeId) {
      const storage = container.resolve(FileStorageManager);
      const native = await resolveNativeSessionHistory(storage, sessionId, resolvedEmployeeId, { readOnly: true });
      if (native) {
        const conversation = await hydrateNativeConversation(storage, {
          id: sessionId, employeeId: resolvedEmployeeId, messages: [], toolExecutions: [],
        }, native, { includeMessages: true, messageLimit: limit });
        history = (conversation.messages as ChatHistoryEntry[]).filter(entry => entry.content.trim());
        nativeHistoryContext = {
          hasOlderMessages: conversation.sessionContext?.hasOlderMessages,
          nextMessageCursor: conversation.sessionContext?.nextMessageCursor,
        };
      }
    }
    if (!resolvedSession && !nativeHistoryContext) {
      return this.createErrorResult(
        `Session '${sessionId}' does not exist for agent '${employeeId}'.`
      );
    }

    if (history.length === 0) {
      const message = nativeHistoryContext?.hasOlderMessages
        ? 'This native history page contains no messages. Use Chat get with nextMessageCursor to read older messages.'
        : `No chat history recorded yet for session ${sessionId}.`;
      return {
        content: [{ type: 'text', text: message }],
        isError: false,
        _meta: { employeeId: resolvedEmployeeId, sessionId, entries: [], ...nativeHistoryContext },
      };
    }

    const summary = formatConversationHistory(history);
    const formattedList = history.map(entry => ({
      role: entry.role,
      content: entry.content,
      timestamp: entry.timestamp,
      truncated: entry.truncated,
    }));

    return {
      content: [{ type: 'text', text: summary }],
      isError: false,
      _meta: {
        employeeId: resolvedEmployeeId,
        sessionId,
        entries: formattedList,
        ...nativeHistoryContext,
      },
    };
  }

  // Helper methods

  private buildSpawnedSubsessionMetadata(
    context: ToolExecutionContext | undefined,
    childEmployeeId: string,
    childSessionId: string
  ): Record<string, string> | null {
    const parentSessionId = context?.sessionId?.trim();
    const parentEmployeeId = context?.employeeId?.trim();
    const parentToolExecutionId = context?.id?.trim();
    if (!parentSessionId || !parentEmployeeId || !parentToolExecutionId) {
      return null;
    }
    if (parentSessionId === childSessionId) {
      return null;
    }
    return {
      parentSessionId,
      parentEmployeeId,
      parentToolExecutionId,
      childSessionId,
      childEmployeeId,
    };
  }

  private resolveSendMessageEmployeeId(
    args: { employee_id?: unknown },
    context?: ToolExecutionContext
  ): string | null {
    return this.resolveEmployeeId(args.employee_id, context);
  }

  private resolveReusableContextSessionId(
    targetEmployeeId: string,
    context?: ToolExecutionContext
  ): string | null {
    const contextSessionId = this.resolveSessionId(undefined, context);
    if (!contextSessionId || contextSessionId === 'hidden') {
      return contextSessionId;
    }
    const contextEmployeeId = context?.employeeId?.trim();
    if (contextEmployeeId && contextEmployeeId !== targetEmployeeId) {
      return null;
    }
    return contextSessionId;
  }

  private async createNewSession(
    employeeId: string,
    agentConfig: AgentConfig,
    preferredSessionId?: string
  ) {
    const sessionId = preferredSessionId ?? this.generateSessionId();
    const sessionPath = getAgentSessionPath(container.resolve<FileStorageManager>('StorageManager'), employeeId, sessionId, { ensureDirectory: true });
    await this.ensureSessionIdentityConfig(sessionPath, {
      employeeId,
      sessionId,
      agentName: agentConfig.name ?? employeeId,
    });
    return { sessionId, sessionPath };
  }

  private async ensureSessionIdentityConfig(
    sessionPath: string,
    identity: { employeeId: string; sessionId: string; agentName?: string | null }
  ): Promise<void> {
    const configPath = path.join(sessionPath, 'session-config.json');
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(configPath)) {
      try {
        existing = JSON.parse(await fs.promises.readFile(configPath, 'utf-8'));
      } catch (error) {
        console.warn('[ChatTool] Failed to parse session config while seeding identity:', error);
      }
    }

    const now = new Date().toISOString();
    await writeSessionConfigFile(configPath, {
      ...existing,
      sessionId: identity.sessionId,
      employeeId: identity.employeeId,
      ...(identity.agentName ? { agentName: identity.agentName } : {}),
      createdAt: existing.createdAt ?? now,
      updatedAt: now,
    });
  }

  private async persistTaskRequesterIdentity(
    sessionPath: string,
    context?: ToolExecutionContext
  ): Promise<void> {
    const metadata = context?.metadata;
    const requestedByEmail =
      typeof metadata?.requestedByEmail === 'string'
        ? metadata.requestedByEmail.trim().toLowerCase()
        : '';
    if (!requestedByEmail) {
      return;
    }

    const configPath = path.join(sessionPath, 'session-config.json');
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(configPath)) {
      try {
        existing = JSON.parse(await fs.promises.readFile(configPath, 'utf-8'));
      } catch (error) {
        console.warn(
          '[ChatTool] Failed to parse session config while persisting requester:',
          error
        );
      }
    }
    const metadataRemoteAuth =
      metadata?.remoteAuth &&
      typeof metadata.remoteAuth === 'object' &&
      !Array.isArray(metadata.remoteAuth)
        ? (metadata.remoteAuth as Record<string, unknown>)
        : {};
    await writeSessionConfigFile(configPath, {
      ...existing,
      requestedByEmail,
      remoteAuth: {
        ...metadataRemoteAuth,
        authMode: 'email',
        userEmail: requestedByEmail,
      },
      updatedAt: new Date().toISOString(),
    });
  }

  private resolveTaskService(): TaskService | null {
    try {
      return container.resolve(TaskService);
    } catch (error) {
      console.warn(
        '[ChatTool] Unable to resolve TaskService for chat-session task mapping:',
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }

  private async persistChatSessionTaskMetadata(
    sessionPath: string,
    taskMetadata: ChatSessionTaskMetadata | null,
    requestedByEmail?: string | null
  ): Promise<void> {
    if (!taskMetadata) {
      return;
    }

    const configPath = path.join(sessionPath, 'session-config.json');
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(configPath)) {
      try {
        existing = JSON.parse(await fs.promises.readFile(configPath, 'utf-8'));
      } catch (error) {
        console.warn('[ChatTool] Failed to parse session config while mapping task:', error);
      }
    }

    await writeSessionConfigFile(configPath, {
      ...existing,
      taskId: taskMetadata.taskId,
      ticketId: taskMetadata.ticketId,
      ticketNumber: taskMetadata.ticketNumber,
      ...(taskMetadata.parentTaskId ? { parentTaskId: taskMetadata.parentTaskId } : {}),
      ...(taskMetadata.blockedByTaskIds && taskMetadata.blockedByTaskIds.length > 0
        ? { blockedByTaskIds: taskMetadata.blockedByTaskIds }
        : {}),
      ...(requestedByEmail ? { requestedByEmail } : {}),
      updatedAt: new Date().toISOString(),
    });
  }

  private resolveTaskRuntimeIdentity(context?: ToolExecutionContext): {
    taskId: string;
    runId: string;
    ownerId: string;
  } | null {
    const taskId =
      typeof context?.metadata?.taskId === 'string' ? context.metadata.taskId.trim() : '';
    const taskRunId =
      typeof context?.metadata?.taskRunId === 'string' ? context.metadata.taskRunId.trim() : '';
    const taskRunOwnerId =
      typeof context?.metadata?.taskRunOwnerId === 'string'
        ? context.metadata.taskRunOwnerId.trim()
        : '';
    if (!taskId || !taskRunId || !taskRunOwnerId) {
      return null;
    }
    return { taskId, runId: taskRunId, ownerId: taskRunOwnerId };
  }

  private async persistTaskRuntimeIdentity(
    sessionPath: string,
    context?: ToolExecutionContext,
    resolvedIdentity?: { taskId: string; runId: string; ownerId: string } | null
  ): Promise<void> {
    const identity = resolvedIdentity ?? this.resolveTaskRuntimeIdentity(context);
    if (!identity) return;

    const configPath = path.join(sessionPath, 'session-config.json');
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(configPath)) {
      try {
        existing = JSON.parse(await fs.promises.readFile(configPath, 'utf-8'));
      } catch (error) {
        console.warn('[ChatTool] Failed to parse session config while mapping task run:', error);
      }
    }

    await writeSessionConfigFile(configPath, {
      ...existing,
      taskId: identity.taskId,
      taskRunId: identity.runId,
      taskRunOwnerId: identity.ownerId,
      updatedAt: new Date().toISOString(),
    });
  }

  private readSessionRequestedByEmail(sessionPath: string): string | null {
    const sessionConfig = readSessionConfig(sessionPath);
    const remoteAuth =
      sessionConfig?.remoteAuth &&
      typeof sessionConfig.remoteAuth === 'object' &&
      !Array.isArray(sessionConfig.remoteAuth)
        ? (sessionConfig.remoteAuth as Record<string, unknown>)
        : null;
    const candidates = [
      sessionConfig?.requestedByEmail,
      remoteAuth?.userEmail,
      remoteAuth?.email,
      remoteAuth?.apiKeyEmail,
    ];

    for (const candidate of candidates) {
      if (typeof candidate !== 'string') {
        continue;
      }
      const normalized = candidate.trim().toLowerCase();
      if (normalized) {
        return normalized;
      }
    }
    return null;
  }

  private async ensureTaskForNewChatSession(params: {
    sessionId: string;
    sessionPath: string;
    agentChatPolicy?: AgentChatPolicy;
    startedByUserTurn?: boolean;
    employeeId: string;
    agentConfig?: AgentConfig | null;
    agentName?: string | null;
    title?: string | null;
    context?: ToolExecutionContext;
    taskRunIdentity?: { taskId: string; runId: string; ownerId: string } | null;
  }): Promise<ChatSessionTaskMetadata | null> {
    // Internal workspace-quality reviews summarize existing task records. Creating a Task for the
    // review chat changes the review fingerprint, which schedules another review and creates an
    // unbounded task-review feedback loop. The caller must mark this system-only invocation
    // explicitly; hidden/user chats retain their existing task-linking behavior.
    if (
      params.context?.metadata?.workspaceTaskQualityReview === true ||
      params.context?.metadata?.completionProofVerifier === true
    ) {
      return null;
    }

    const taskService = this.resolveTaskService();
    if (!taskService) {
      return null;
    }

    const parentSessionId = params.context?.sessionId?.trim();
    const parentEmployeeId = params.context?.employeeId?.trim();
    const sourceTaskId =
      typeof params.context?.metadata?.taskId === 'string' &&
      params.context.metadata.taskId.trim().length > 0
        ? params.context.metadata.taskId.trim()
        : null;
    let parentTaskId: string | null = null;
    let requestedByEmail = this.readSessionRequestedByEmail(params.sessionPath);

    if (parentSessionId && parentSessionId !== 'hidden' && parentSessionId !== params.sessionId) {
      const parentTask = await taskService.resolveTaskBySessionId(parentSessionId);
      if (parentTask) {
        parentTaskId = parentTask.id;
        const parentRecord = parentTask as Record<string, unknown>;
        // An existing parent task is the normal delegation path. Preserve its
        // requester just as we do when creating the parent's task below.
        const parentRequestedByEmail =
          typeof parentRecord.requestedByEmail === 'string'
            ? parentRecord.requestedByEmail.trim().toLowerCase()
            : null;
        requestedByEmail =
          requestedByEmail ??
          (parentRequestedByEmail ||
            (parentEmployeeId
              ? this.readSessionRequestedByEmail(
                  this.getSessionPath(parentEmployeeId, parentSessionId)
                )
              : null));
      } else if (parentEmployeeId) {
        const parentSessionPath = this.getSessionPath(parentEmployeeId, parentSessionId);
        const parentConfig = readSessionConfig(parentSessionPath);
        const parentRequestedByEmail = this.readSessionRequestedByEmail(parentSessionPath);
        const parentMetadata = await taskService.ensureTaskForChatSession({
          sessionId: parentSessionId,
          employeeId: parentEmployeeId,
          agentName:
            typeof parentConfig?.agentName === 'string' && parentConfig.agentName.trim()
              ? parentConfig.agentName.trim()
              : parentEmployeeId,
          title:
            typeof parentConfig?.title === 'string' && parentConfig.title.trim()
              ? parentConfig.title.trim()
              : null,
          requestedByEmail: parentRequestedByEmail,
        });
        parentTaskId = parentMetadata?.taskId ?? null;
        requestedByEmail = requestedByEmail ?? parentRequestedByEmail;
      }
    }

    const taskMetadata = await taskService.ensureTaskForChatSession({
      sessionId: params.sessionId,
      employeeId: params.employeeId,
      agentChatPolicy: params.agentChatPolicy,
      startedByUserTurn: params.startedByUserTurn,
      taskId: sourceTaskId,
      agentName: params.agentName,
      title: params.title,
      requestedByEmail,
      parentTaskId,
    });
    await this.persistChatSessionTaskMetadata(params.sessionPath, taskMetadata, requestedByEmail);
    return taskMetadata;
  }

  private resolveInvocationAgentConfig(
    agentConfig: AgentConfig,
    _sessionPath?: string,
    explicitToolIds?: string[] | null
  ): AgentConfig {
    if (!explicitToolIds) {
      return agentConfig;
    }

    return {
      ...agentConfig,
      toolIds: [...explicitToolIds] as AgentConfig['toolIds'],
    };
  }

  private resolveWakeWords(agentConfig: AgentConfig, wakeWordOverride?: string): string[] {
    if (wakeWordOverride && wakeWordOverride.trim().length > 0) {
      return [wakeWordOverride.trim()];
    }
    if (Array.isArray(agentConfig.wakeWords) && agentConfig.wakeWords.length > 0) {
      return agentConfig.wakeWords.filter(
        word => typeof word === 'string' && word.trim().length > 0
      );
    }
    const name = agentConfig.name?.trim();
    if (!name) return [];
    const firstWord = name.split(/\s+/)[0]?.trim();
    return firstWord ? [firstWord] : [];
  }

  private isAudioSendMessage(args: SendMessageInput): args is SendMessageAudioInput {
    const audioPath = (args as { audio_path?: string }).audio_path;
    return typeof audioPath === 'string' && audioPath.trim().length > 0;
  }

  private isTextSendMessage(args: SendMessageInput): args is SendMessageTextInput {
    const message = (args as { message?: string }).message;
    return typeof message === 'string' && message.trim().length > 0;
  }

  private async runVoiceWebSocketConversation({
    sessionId,
    sessionPath,
    employeeId,
    agentName,
    audioPath,
    authorMetadata,
    localSdkOperator,
    wakeWords,
    recordConversationAudio,
    includeInputAudio,
    simulateRealtime,
    ttsVoice,
    ttsSpeed,
    trailingSilenceMs = 1000,
  }: {
    sessionId: string;
    sessionPath: string;
    employeeId: string;
    agentName: string;
    audioPath: string;
    authorMetadata: Record<string, unknown>;
    localSdkOperator: boolean;
    wakeWords: string[];
    recordConversationAudio: boolean;
    includeInputAudio: boolean;
    simulateRealtime: boolean;
    ttsVoice?: string | null;
    ttsSpeed?: number | null;
    trailingSilenceMs?: number;
  }): Promise<{
    transcript: string;
    responseText: string;
    conversationAudioPath?: string;
    timings: Record<string, number>;
  }> {
    const { pcm, sampleRate } = this.readWavPcm(audioPath);
    const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';
    const { voiceWebSocketService } = await import('../../../../voice/voice-websocket-service');
    const inputId = voiceWebSocketService.registerAudioInput({ employeeId, sessionId, path: audioPath, localSdkOperator,
      author: authorMetadata.author as Parameters<typeof voiceWebSocketService.registerAudioInput>[0]['author'] });
    const ws = new WebSocket(`ws://localhost:${serverPort}/voice/ws?acceptedAudioInput=${encodeURIComponent(inputId)}`,
      { headers: getLocalSdkAuthorizationHeaders() });

    const timings: Record<string, number> = {};
    let transcript = '';
    let responseText = '';
    const ttsSegments: Array<{ startMs: number; buffers: Buffer[]; sampleRate?: number }> = [];
    let activeTts: { startMs: number; buffers: Buffer[]; sampleRate?: number } | null = null;

    const runStart = Date.now();
    timings.startedAt = runStart;

    const awaitReady = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Voice WebSocket connection timeout.'));
      }, 10000);
      ws.on('open', () => {
        clearTimeout(timeout);
        resolve();
      });
      ws.on('error', err => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    const voiceCompletion = waitForVoiceAudioCompletion(ws, { requireAudio: recordConversationAudio });

    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        const text =
          typeof data === 'string' ? data : Buffer.from(data as ArrayBuffer).toString('utf8');
        try {
          const msg = JSON.parse(text);
          if (msg.type === 'transcription') {
            transcript = typeof msg.text === 'string' ? msg.text : transcript;
            timings.transcriptionAt = Date.now();
          } else if (msg.type === 'llm_start') {
            timings.llmStartAt = Date.now();
          } else if (msg.type === 'llm_end') {
            responseText = typeof msg.text === 'string' ? msg.text : responseText;
            timings.llmEndAt = Date.now();
          } else if (msg.type === 'response_complete') {
            timings.llmEndAt = timings.llmEndAt ?? Date.now();
          } else if (msg.type === 'tts_start') {
            timings.ttsStartAt = timings.ttsStartAt ?? Date.now();
            activeTts = { startMs: Date.now(), buffers: [] };
          } else if (msg.type === 'tts_end') {
            if (activeTts) {
              ttsSegments.push(activeTts);
              activeTts = null;
            }
            timings.ttsEndAt = Date.now();
          }
        } catch {
          // ignore malformed json
        }
        return;
      }

      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (activeTts) {
        activeTts.buffers.push(buffer);
      }
    });

    try {
      await awaitReady;

      console.log(
        `🎤 [ChatTool] VoiceWS config: sessionId=${sessionId}, disableWakeWord=true, wakeWords=${wakeWords.join(', ') || 'none'}, sampleRate=${sampleRate}`
      );
      ws.send(
        JSON.stringify({
          type: 'config',
          sessionId,
          employeeId,
          agentName,
          language: 'en',
          sampleRate,
          serverLoop: true,
          enableIntentClassification: false,
          wakeWords,
          disableWakeWord: true,
        })
      );

      await this.streamPcmToWebSocket(ws, pcm, sampleRate, simulateRealtime, trailingSilenceMs);

      await voiceCompletion.completion;
    } finally {
      voiceCompletion.cancel();
      voiceWebSocketService.releaseAudioInput(inputId);
      ws.terminate();
    }

    if (recordConversationAudio && ttsSegments.length === 0 && sessionPath) {
      const fallbackResponse = responseText || this.getLatestAssistantMessage(sessionPath);
      if (fallbackResponse) {
        const { voice, lang } = resolveVoiceAndLanguage(
          ttsVoice ?? undefined,
          undefined,
          fallbackResponse
        );
        const speed =
          typeof ttsSpeed === 'number' && Number.isFinite(ttsSpeed) ? ttsSpeed : undefined;
        const fallbackPath = path.join(
          path.dirname(audioPath),
          `voice-fallback-${sessionId}-${Date.now()}.wav`
        );
        await synthesizeCartesiaToFile(fallbackResponse, {
          outputPath: fallbackPath,
          voiceId: voice,
          speed,
          language: lang,
        });
        if (fs.existsSync(fallbackPath)) {
          const wavBuffer = fs.readFileSync(fallbackPath);
          const inputDurationMs = (pcm.length / 2 / sampleRate) * 1000;
          ttsSegments.push({
            startMs: runStart + inputDurationMs + 250,
            buffers: [wavBuffer],
          });
        }
      }
    }

    const stitchedConversationAudioPath = recordConversationAudio
      ? this.writeConversationAudio({
          sessionId,
          input: includeInputAudio ? { pcm, sampleRate } : null,
          ttsSegments,
          runStart,
        })
      : undefined;
    const conversationAudioPath =
      stitchedConversationAudioPath ||
      (recordConversationAudio && includeInputAudio ? audioPath : undefined);

    return {
      transcript,
      responseText,
      conversationAudioPath,
      timings,
    };
  }

  private readWavPcm(filePath: string): { pcm: Buffer; sampleRate: number } {
    const wavData = fs.readFileSync(filePath);
    if (wavData.length < 44) {
      throw new Error('WAV file too short');
    }
    const riffId = wavData.toString('ascii', 0, 4);
    const waveId = wavData.toString('ascii', 8, 12);
    if (riffId !== 'RIFF' || waveId !== 'WAVE') {
      throw new Error('Invalid WAV file format');
    }
    let offset = 12;
    let dataOffset = 0;
    let dataSize = 0;
    let sampleRate = 16000;
    while (offset + 8 <= wavData.length) {
      const chunkId = wavData.toString('ascii', offset, offset + 4);
      const chunkSize = wavData.readUInt32LE(offset + 4);
      if (chunkId === 'fmt ') {
        sampleRate = wavData.readUInt32LE(offset + 12);
      } else if (chunkId === 'data') {
        dataOffset = offset + 8;
        dataSize = chunkSize;
        break;
      }
      offset += 8 + chunkSize + (chunkSize % 2);
    }
    if (!dataOffset || !dataSize) {
      throw new Error('Could not find data chunk in WAV file');
    }
    return { pcm: wavData.subarray(dataOffset, dataOffset + dataSize), sampleRate };
  }

  private captureDispatchTimelineBaseline(sessionPath?: string): DispatchTimelineBaseline {
    const capturedAtMs = Date.now();
    if (!sessionPath || !hasSessionTimelineEntries(sessionPath)) {
      return { sequence: -1, capturedAtMs };
    }
    const [latestEntry] = readRecentSessionTimelineEntries(sessionPath, {
      limit: 1,
      newestFirst: true,
    });
    return {
      sequence: latestEntry && Number.isFinite(latestEntry.sequence) ? latestEntry.sequence : -1,
      capturedAtMs,
    };
  }

  private getLatestAssistantMessage(
    sessionPath: string,
    after?: DispatchTimelineBaseline,
    onMetadata?: (metadata: Record<string, unknown> | undefined) => void
  ): string | null {
    if (!hasSessionTimelineEntries(sessionPath)) {
      return null;
    }
    const recentEntries = readRecentSessionTimelineEntries(sessionPath, {
      limit: 20,
      newestFirst: true,
      roles: ['assistant'],
      ...(after
        ? { predicate: entry => Number.isFinite(entry.sequence) && entry.sequence > after.sequence }
        : {}),
    });
    for (const entry of recentEntries) {
      if (after && (!Number.isFinite(entry.sequence) || entry.sequence <= after.sequence)) {
        continue;
      }
      if (entry.role === 'assistant' && typeof entry.content === 'string' && entry.content.trim()) {
        onMetadata?.(entry.metadata as Record<string, unknown> | undefined);
        return entry.content.trim();
      }
    }
    return null;
  }

  private async waitForPersistedAssistantMessage(
    sessionPath: string,
    after: DispatchTimelineBaseline,
    timeoutMs: number = 20_000
  ): Promise<string | null> {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      const message = this.getLatestAssistantMessage(sessionPath, after);
      if (message) {
        return message;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return this.getLatestAssistantMessage(sessionPath, after);
  }

  private async streamPcmToWebSocket(
    ws: WebSocket,
    pcm: Buffer,
    sampleRate: number,
    simulateRealtime: boolean,
    trailingSilenceMs: number
  ): Promise<void> {
    const samplesPerFrame = 4096;
    const frameBytes = samplesPerFrame * 2;
    const frameDurationMs = (samplesPerFrame / sampleRate) * 1000;
    for (let offset = 0; offset + frameBytes <= pcm.length; offset += frameBytes) {
      const frame = pcm.subarray(offset, offset + frameBytes);
      ws.send(frame);
      if (simulateRealtime) {
        await new Promise(resolve => setTimeout(resolve, frameDurationMs));
      }
    }
    if (trailingSilenceMs > 0) {
      const silenceSamples = Math.ceil((trailingSilenceMs / 1000) * sampleRate);
      const silenceFrames = Math.ceil(silenceSamples / samplesPerFrame);
      const silenceFrame = Buffer.alloc(frameBytes);
      for (let i = 0; i < silenceFrames; i += 1) {
        ws.send(silenceFrame);
        if (simulateRealtime) {
          await new Promise(resolve => setTimeout(resolve, frameDurationMs));
        }
      }
    }
  }

  private writeConversationAudio({
    sessionId,
    input,
    ttsSegments,
    runStart,
  }: {
    sessionId: string;
    input: { pcm: Buffer; sampleRate: number } | null;
    ttsSegments: Array<{ startMs: number; buffers: Buffer[]; sampleRate?: number }>;
    runStart: number;
  }): string | undefined {
    if (ttsSegments.length === 0) {
      if (!input) {
        return undefined;
      }
      const logsDir = path.join(PathManager.getUserDataPath(), 'logs', 'voice-experiments');
      fs.mkdirSync(logsDir, { recursive: true });
      const outputPath = path.join(logsDir, `conversation-${sessionId}-${Date.now()}.wav`);
      writeWavFile(outputPath, input.pcm, input.sampleRate);
      return outputPath;
    }
    const parsedSegments: Array<{ startMs: number; pcm: Buffer; sampleRate: number }> = [];
    for (const segment of ttsSegments) {
      const wavBuffer = Buffer.concat(segment.buffers);
      try {
        const parsed = this.readWavPcmFromBuffer(wavBuffer);
        parsedSegments.push({
          startMs: segment.startMs,
          pcm: parsed.pcm,
          sampleRate: parsed.sampleRate,
        });
      } catch {
        // Skip segments we can't decode
      }
    }
    if (parsedSegments.length === 0) return undefined;

    const targetSampleRate = parsedSegments[0].sampleRate;
    const output: Buffer[] = [];
    let cursorMs = 0;

    if (input && input.sampleRate === targetSampleRate) {
      output.push(input.pcm);
      cursorMs = (input.pcm.length / 2 / targetSampleRate) * 1000;
    }

    for (const segment of parsedSegments) {
      if (segment.sampleRate !== targetSampleRate) {
        continue;
      }
      const startMs = Math.max(0, segment.startMs - runStart);
      if (startMs > cursorMs) {
        const silenceSamples = Math.round(((startMs - cursorMs) / 1000) * targetSampleRate);
        output.push(Buffer.alloc(silenceSamples * 2));
        cursorMs = startMs;
      }
      output.push(segment.pcm);
      cursorMs += (segment.pcm.length / 2 / targetSampleRate) * 1000;
    }

    const logsDir = path.join(PathManager.getUserDataPath(), 'logs', 'voice-experiments');
    fs.mkdirSync(logsDir, { recursive: true });
    const outputPath = path.join(logsDir, `conversation-${sessionId}-${Date.now()}.wav`);
    writeWavFile(outputPath, Buffer.concat(output), targetSampleRate);
    return outputPath;
  }

  private readWavPcmFromBuffer(wavData: Buffer): { pcm: Buffer; sampleRate: number } {
    if (wavData.length < 44) {
      throw new Error('WAV buffer too short');
    }
    const riffId = wavData.toString('ascii', 0, 4);
    const waveId = wavData.toString('ascii', 8, 12);
    if (riffId !== 'RIFF' || waveId !== 'WAVE') {
      throw new Error('Invalid WAV buffer format');
    }
    let offset = 12;
    let dataOffset = 0;
    let dataSize = 0;
    let sampleRate = 16000;
    while (offset + 8 <= wavData.length) {
      const chunkId = wavData.toString('ascii', offset, offset + 4);
      const chunkSize = wavData.readUInt32LE(offset + 4);
      if (chunkId === 'fmt ') {
        sampleRate = wavData.readUInt32LE(offset + 12);
      } else if (chunkId === 'data') {
        dataOffset = offset + 8;
        dataSize = chunkSize;
        break;
      }
      offset += 8 + chunkSize + (chunkSize % 2);
    }
    if (!dataOffset || !dataSize) {
      throw new Error('Could not find data chunk in WAV buffer');
    }
    return { pcm: wavData.subarray(dataOffset, dataOffset + dataSize), sampleRate };
  }

  private async persistSessionContext(
    sessionPath: string,
    provider: Provider,
    model: string | null,
    context: string | null,
    agentVersion?: number | null,
    toolIds?: string[] | null,
    reasoningEffort?: ProviderReasoningEffort | null,
    reasoningEffortOverride?: ProviderReasoningEffort | null,
    modelConnectionSource?: 'device',
    admittedConnectionSettings?: Pick<ProviderModelSettings, 'useModelProxy' | 'chatEndpointId'>
  ): Promise<void> {
    const configPath = path.join(sessionPath, 'session-config.json');
    const timestamp = new Date().toISOString();

    let existing: Record<string, unknown> | null = null;
    if (fs.existsSync(configPath)) {
      try {
        const raw = await fs.promises.readFile(configPath, 'utf-8');
        existing = JSON.parse(raw);
      } catch (error) {
        throw new Error("Could not read the chat's saved model settings. No message was sent.", { cause: error });
      }
    }

    const existingProviderSettings =
      (existing?.providerSettings as Record<string, unknown> | undefined) ?? {};
    const nextProviderSettings: Record<string, unknown> = {
      ...existingProviderSettings,
      chatProvider: provider,
      chatModel: model ?? null,
      ...admittedConnectionSettings,
    };
    if (reasoningEffort) {
      nextProviderSettings.reasoningEffort = reasoningEffort;
    }

    const nextConfig: Record<string, unknown> = {
      ...(existing ?? {}),
      providerSettings: nextProviderSettings,
      ...(reasoningEffortOverride ? { reasoningEffortOverride } : {}),
      providerSource: 'session',
      ...(modelConnectionSource ? { modelConnectionSource } : {}),
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };

    if (typeof agentVersion === 'number') {
      nextConfig.agentVersion = agentVersion;
    } else if (existing?.agentVersion !== undefined) {
      nextConfig.agentVersion = existing.agentVersion;
    }

    if (context) {
      nextConfig.context = context;
    } else if (existing?.context) {
      nextConfig.context = existing.context;
    }

    if (Array.isArray(toolIds) && toolIds.length > 0) {
      nextConfig.toolIds = [...toolIds];
    } else if (existing?.toolIds !== undefined) {
      nextConfig.toolIds = existing.toolIds;
    }

    try {
      await writeSessionConfigFile(configPath, nextConfig);
    } catch (error) {
      throw new Error("Could not save the chat's model settings. No message was sent.", { cause: error });
    }
  }

  private resolvePreferredProjectPath(): string | null {
    return resolveAglitWorkspaceRoot() ?? resolveProviderWorkingDirectory();
  }

  private async persistSessionProjectPath(sessionPath: string): Promise<void> {
    const preferredPath = this.resolvePreferredProjectPath();
    if (!preferredPath) {
      return;
    }

    const configPath = path.join(sessionPath, 'session-config.json');
    let existing: Record<string, unknown> = {};

    if (fs.existsSync(configPath)) {
      try {
        const raw = await fs.promises.readFile(configPath, 'utf-8');
        existing = JSON.parse(raw) as Record<string, unknown>;
      } catch (error) {
        console.warn(
          '[ChatTool] Failed to parse session-config.json for project path update:',
          error
        );
      }
    }

    if (existing.reassignedProject || existing.syncedProject || existing.workingDirectorySource === 'user') return;

    const currentProject =
      typeof existing.project === 'string' && existing.project.trim().length > 0
        ? path.resolve(existing.project)
        : null;
    const currentWorkingDirectory =
      typeof existing.workingDirectory === 'string' && existing.workingDirectory.trim().length > 0
        ? path.resolve(existing.workingDirectory)
        : null;

    if (currentProject === preferredPath && currentWorkingDirectory === preferredPath) {
      return;
    }

    const now = new Date().toISOString();
    const nextConfig: Record<string, unknown> = {
      ...existing,
      project: preferredPath,
      workingDirectory: preferredPath,
      createdAt: existing.createdAt ?? now,
      updatedAt: now,
    };

    try {
      await writeSessionConfigFile(configPath, nextConfig);
    } catch (error) {
      console.warn('[ChatTool] Failed to persist session project path:', error);
    }
  }

  private deriveTaskChatTitle(message: string | null | undefined): string | null {
    if (typeof message !== 'string') {
      return null;
    }
    const trimmed = message.trim();
    if (!trimmed) {
      return null;
    }

    const taskTitleMatch = trimmed.match(/^Task title:\s*(.+)$/im);
    if (taskTitleMatch?.[1]?.trim()) {
      return taskTitleMatch[1].trim();
    }

    const userRequestMatch = trimmed.match(
      /(?:^|\n)User Request:\s*\n([\s\S]+?)(?:\n\n(?:Respond with|Task title:|Continue the conversation|Use a clear title)|$)/i
    );
    const source = userRequestMatch?.[1]?.trim() || trimmed;
    const meaningfulLines = source
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => {
        if (!line) return false;
        if (/^you are being invoked via/i.test(line)) return false;
        if (/^answer the request below/i.test(line)) return false;
        if (/^respond with the best possible answer/i.test(line)) return false;
        if (/^continue the conversation naturally/i.test(line)) return false;
        return true;
      });
    const candidate = meaningfulLines[0] || source.replace(/\s+/g, ' ').trim();
    if (!candidate || /^you are being invoked/i.test(candidate)) {
      return null;
    }
    return candidate.length > 96 ? `${candidate.slice(0, 93).trim()}...` : candidate;
  }

  private buildCreatePrompt(
    message: string,
    attachments: ProcessedAttachment[],
    sessionContext: string | null
  ): string {
    const sections = [
      'You are being invoked via `p1_chat`. Answer the request below using the embedded attachments as context.',
    ];
    if (sessionContext) {
      sections.push(`Session context:\n${sessionContext}`);
    }
    sections.push(`User Request:\n${message.trim()}`);

    const attachmentBlocks = this.buildAttachmentSection(attachments);
    if (attachmentBlocks.length > 0) {
      sections.push(...attachmentBlocks);
    }

    sections.push(
      'Respond with the best possible answer referencing the attachments when helpful.'
    );
    return sections.join('\n\n');
  }

  private buildNativeFollowUpPrompt(message: string, attachments: ProcessedAttachment[]): string {
    return [message.trim(), ...this.buildAttachmentSection(attachments)].join('\n\n');
  }

  private buildAsyncSummary(
    employeeId: string,
    sessionId: string,
    sessionPath: string,
    attachmentCount: number
  ): string {
    const lines = [
      `Chat request queued for agent ${employeeId}.`,
      `Session ID: ${sessionId}`,
      `Working directory: ${sessionPath}`,
    ];

    if (attachmentCount > 0) {
      lines.push(`Attachments embedded: ${attachmentCount}`);
    }

    lines.push(
      '',
      'The request is queued. Continue independent work; use p1_chat action="view" with this session_id when you need to inspect progress.'
    );

    return lines.join('\n');
  }

  private buildFollowUpSummary(
    sessionId: string,
    message: string,
    answer: string,
    attachments: ProcessedAttachment[]
  ): string {
    const lines = [
      `**Follow-up sent to session ${sessionId}**`,
      '',
      '**Request**',
      message,
      '',
      '**Response**',
      answer,
    ];

    if (attachments.length > 0) {
      lines.push('', '**Attachments**');
      attachments.forEach(att => {
        lines.push(`- ${att.label} (${att.sizeLabel}${att.mimeType ? `, ${att.mimeType}` : ''})`);
      });
    }

    return lines.join('\n');
  }

  private buildQueuedFollowUpSummary(
    sessionId: string,
    message: string,
    attachmentCount: number
  ): string {
    const lines = [`Follow-up queued for session ${sessionId}.`, '', '**Request**', message];

    if (attachmentCount > 0) {
      lines.push('', `Attachments embedded: ${attachmentCount}`);
    }

    lines.push(
      '',
      'The follow-up is queued for this session. Continue independent work; use p1_chat action="view" with this session_id when you need to inspect progress.'
    );

    return lines.join('\n');
  }

  private scheduleBackgroundInvocation(params: {
    employeeId: string;
    sessionId: string;
    sessionPath: string;
    prompt: string;
    provider: Provider;
    model?: string | null;
    reasoningEffort?: ProviderReasoningEffort | null;
    agentConfig?: AgentConfig | null;
    context?: ToolExecutionContext;
    taskRunIdentity?: { taskId: string; runId: string; ownerId: string } | null;
    imageAttachment?: { path: string; mimeType: string };
    codexResumeSessionId?: string | null;
  }): void {
    void (async () => {
      try {
        const invoke = () => invokeSession({
          employeeId: params.employeeId,
          sessionId: params.sessionId,
          query: params.prompt,
          runtimeGeneratedAttribution: true,
          provider: params.provider,
          model: params.model ?? params.agentConfig?.providerSettings?.chatModel ?? null,
          reasoningEffort: params.reasoningEffort,
          requestScopedPublicApiToken: params.context?.publicApiAccessToken ?? null,
          suppressUserMessageLog: true,
          recordUserMessage: false,
          imageAttachment: params.imageAttachment,
          codexResumeSessionId: params.codexResumeSessionId,
          // A dispatched message is new work in the existing native session. Task ownership
          // does not make it unattended recovery, which must honor prior release markers.
          taskRunIdentity:
            params.taskRunIdentity ?? this.resolveTaskRuntimeIdentity(params.context) ?? undefined,
        });
        // A launch is refused while the chat's current turn still owns the session (a wake,
        // hint or resume sent mid-turn). Deliver it after that turn ends instead of dropping it.
        let success = await invoke();
        const deadline = Date.now() + BACKGROUND_SEND_BUSY_WAIT_MS;
        while (!success && hasProviderInvocationOwnerForSession(params.sessionId) && Date.now() < deadline) {
          while (hasProviderInvocationOwnerForSession(params.sessionId) && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, BACKGROUND_SEND_BUSY_POLL_MS));
          }
          if (hasProviderInvocationOwnerForSession(params.sessionId)) break;
          console.log(`[ChatTool] Session ${params.sessionId} finished its turn; delivering the queued message`);
          success = await invoke();
        }
        if (!success) {
          throw new Error('invokeSession returned false');
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(
          `[ChatTool] Provider invocation failed for session ${params.sessionId}:`,
          error
        );
        this.appendConversationEntry(
          params.sessionPath,
          {
            role: 'system',
            content: `Provider invocation failed: ${message}`,
            metadata: {
              provider: params.provider ?? 'unknown',
              source: this.id,
              error: true,
            },
          },
          {
            employeeId: params.employeeId,
            sessionId: params.sessionId,
            agentName: params.agentConfig?.name ?? params.employeeId,
          }
        );
      }
    })();
  }

  private async enableAgentMode(sessionId: string, sessionPath: string): Promise<void> {
    try {
      setSessionAutoApproveTools(sessionId, true);
      await updateSessionAgentMode(sessionPath, { autoApproveTools: true });
      console.log(`[ChatTool] Autopilot enabled (autoApproveTools=true) for session ${sessionId}`);
    } catch (error) {
      console.warn('[ChatTool] Failed to enable autopilot for session:', error);
    }
  }

  /**
   * Set agent mode (auto-approve tools) for a session
   */
  private async setAgentMode(
    args: SetAgentModeArgs,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const contextEmployeeId = this.resolveEmployeeId(undefined, context);
    if (!contextEmployeeId) {
      return this.createErrorResult('Agent ID is required.');
    }
    const requestedEmployeeIdRaw = args.employee_id;
    const requestedEmployeeId =
      typeof requestedEmployeeIdRaw === 'string' && requestedEmployeeIdRaw.trim().length > 0
        ? requestedEmployeeIdRaw.trim()
        : null;
    const employeeId =
      contextEmployeeId === 'root-agent' && requestedEmployeeId ? requestedEmployeeId : contextEmployeeId;

    const sessionId = this.resolveSessionId(args.session_id, context);
    if (!sessionId) {
      return this.createErrorResult('Session ID is required to set the approval method.');
    }

    const toolApprovalMode = args.tool_approval_mode;
    const autoApprove = toolApprovalMode ? false : args.auto_approve_tools === true;

    const resolvedSession = this.resolveExistingSession(employeeId, sessionId);
    if (!resolvedSession) {
      return this.createErrorResult(
        `Session '${sessionId}' does not exist for agent '${employeeId}'.`
      );
    }
    const { sessionPath } = resolvedSession;

    try {
      await updateSessionAgentMode(sessionPath, {
        autoApproveTools: autoApprove,
        ...(toolApprovalMode ? { toolApprovalMode } : {}),
      });
      setSessionAutoApproveTools(sessionId, autoApprove);

      const modeLabel = toolApprovalMode ?? (autoApprove ? 'automatic' : 'manual');
      console.log(`[ChatTool] Approval method ${modeLabel} for session ${sessionId}`);

      return {
        content: [{ type: 'text', text: `Approval method saved for this chat: ${modeLabel}.` }],
        isError: false,
        structuredContent: {
          action: 'set_agent_mode',
          success: true,
          autoApproveTools: autoApprove,
          ...(toolApprovalMode ? { toolApprovalMode } : {}),
        },
        _meta: {
          sessionId,
          autoApproveTools: autoApprove,
          ...(toolApprovalMode ? { toolApprovalMode } : {}),
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ChatTool] Failed to set approval method:', error);
      return this.createErrorResult(`Failed to set approval method: ${message}`);
    }
  }

  /**
   * Set voice mode for a session
   */
  private async setVoiceMode(
    args: SetVoiceModeInput,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const employeeId = args.employee_id || this.resolveEmployeeId(undefined, context);
    if (!employeeId) {
      return this.createErrorResult('Agent ID is required.');
    }

    const sessionId = this.resolveSessionId(args.session_id, context);
    if (!sessionId) {
      return this.createErrorResult('Session ID is required to set voice mode.');
    }

    const voiceMode = args.voice_mode === true;

    const resolvedSession = this.resolveExistingSession(employeeId, sessionId);
    if (!resolvedSession) {
      return this.createErrorResult(
        `Session '${sessionId}' does not exist for agent '${employeeId}'.`
      );
    }
    const { sessionPath } = resolvedSession;

    try {
      await updateSessionVoiceMode(sessionPath, voiceMode);

      const modeLabel = voiceMode ? 'enabled' : 'disabled';
      console.log(`[ChatTool] Voice mode ${modeLabel} for session ${sessionId}`);

      return {
        content: [{ type: 'text', text: `Voice mode ${modeLabel} for session ${sessionId}.` }],
        isError: false,
        _meta: { sessionId, voiceMode },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ChatTool] Failed to set voice mode:', error);
      return this.createErrorResult(`Failed to set voice mode: ${message}`);
    }
  }

  /**
   * Update provider settings for an existing session. A running turn is released
   * first and the chat continues on the new model, like a reassignment.
   */
  private async setProviderSettings(
    args: SetProviderSettingsInput,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const employeeId = args.employee_id || this.resolveEmployeeId(undefined, context);
    if (!employeeId) {
      return this.createErrorResult('Agent ID is required.');
    }

    const sessionId = this.resolveSessionId(args.session_id, context);
    if (!sessionId) {
      return this.createErrorResult('Session ID is required to set provider settings.');
    }

    const updates = args.provider_settings ?? null;
    if (!updates || typeof updates !== 'object') {
      return this.createErrorResult('provider_settings is required.');
    }

    const normalizedChatProvider =
      typeof updates.chatProvider === 'string'
        ? normalizeProviderInput(updates.chatProvider)
        : (updates.chatProvider ?? null);
    if (typeof updates.chatProvider === 'string' && !normalizedChatProvider) {
      return this.createErrorResult(`Unknown chatProvider "${updates.chatProvider}".`);
    }

    const normalizeModelValue = (value?: string | null) => {
      if (typeof value !== 'string') {
        return value ?? null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };

    const chatEndpointId = 'chatEndpointId' in updates && typeof updates.chatEndpointId === 'string'
      ? updates.chatEndpointId.trim() : undefined;
    // Only the keys that were sent change. A reasoning-only or compaction-only save used to
    // clear the chat's model, because an absent model was written as "no model".
    const sent = (key: string) => Object.prototype.hasOwnProperty.call(updates, key);
    const changesModel = ['chatProvider', 'chatModel', 'chatEndpointId', 'useModelProxy', 'reasoningEffort'].some(sent);
    const compaction: { autoCompactTokens?: number | null } = sent('autoCompactTokens') ? {
      autoCompactTokens: typeof updates.autoCompactTokens === 'number' && Number.isInteger(updates.autoCompactTokens) &&
        updates.autoCompactTokens >= 50_000 && updates.autoCompactTokens <= 1_000_000 ? updates.autoCompactTokens : null,
    } : {};
    const requireExactConnection = 'requireExactConnection' in updates && updates.requireExactConnection === true;
    if (requireExactConnection && (!chatEndpointId || updates.useModelProxy !== true || !updates.chatModel || !normalizedChatProvider)) {
      return this.createErrorResult('Select a connection, provider and model together.');
    }
    const cleanedSettings: ProviderModelSettings & { requireExactConnection?: boolean } = {
      ...(requireExactConnection ? { requireExactConnection: true } : {}),
      ...(sent('chatProvider') ? { chatProvider: normalizedChatProvider ?? undefined } : {}),
      ...(sent('chatModel') ? { chatModel: normalizeModelValue(updates.chatModel) ?? undefined } : {}),
      ...(typeof updates.useModelProxy === 'boolean' ? { useModelProxy: updates.useModelProxy } : {}),
      ...(chatEndpointId !== undefined ? { chatEndpointId } : {}),
      ...(Object.prototype.hasOwnProperty.call(updates, 'reasoningEffort') || chatEndpointId !== undefined
        ? { reasoningEffort: normalizeReasoningEffortInput(updates.reasoningEffort) ?? undefined }
        : {}),
    };

    const resolvedSession = this.resolveExistingSession(employeeId, sessionId);
    if (!resolvedSession) {
      return this.createErrorResult(
        `Session '${sessionId}' does not exist for agent '${employeeId}'.`
      );
    }
    const { sessionPath } = resolvedSession;

    // An account belongs to the model it was chosen with. Keeping it after a model
    // change pinned chats to an account that cannot serve the new model.
    const previousSettings = readSessionConfig(sessionPath)?.providerSettings;
    // The managed pool is a routing choice across models, not a single login.
    // An explicit endpoint change or proxy opt-out still takes precedence.
    const keepManagedPool = previousSettings?.chatEndpointId === AGLIT_ACCOUNT_POOL_CONNECTION_ID &&
      (cleanedSettings.useModelProxy ?? previousSettings.useModelProxy) === true;
    if (
      chatEndpointId === undefined && !keepManagedPool &&
      ((cleanedSettings.chatProvider &&
        cleanedSettings.chatProvider !== normalizeProviderInput(previousSettings?.chatProvider ?? undefined)) ||
        (cleanedSettings.chatModel && cleanedSettings.chatModel !== previousSettings?.chatModel))
    ) {
      cleanedSettings.chatEndpointId = '';
    }

    // The receiving employee decides which account serves an explicit model. A sender's
    // catalog or a chat's earlier provider label must not pin a provider that cannot run it.
    // Codex keeps its pinned-model path, and a host without a broker saves as before.
    let admittedDeviceRoute = false;
    const requestedModel = cleanedSettings.chatModel;
    if (requestedModel && !isProviderDefaultModelSelection(requestedModel)) {
      const savedSettings = readSessionConfig(sessionPath)?.providerSettings;
      const requestedProvider = cleanedSettings.chatProvider ?? undefined;
      const managedPool = (chatEndpointId ?? savedSettings?.chatEndpointId) === AGLIT_ACCOUNT_POOL_CONNECTION_ID &&
        (cleanedSettings.useModelProxy ?? savedSettings?.useModelProxy) === true;
      const keepsCodexPin = !managedPool &&
        (requestedProvider ?? normalizeProviderInput(savedSettings?.chatProvider ?? undefined)) === 'codex';
      const storage = container.resolve(FileStorageManager);
      try {
        await prepareSelectedUserModelConnection(storage);
        if (hasUserModelConnectionBroker()) {
          const device = (await container.resolve(SystemSettingsService).getSettings()).providerSettings;
          const useModelProxy =
            cleanedSettings.useModelProxy ?? savedSettings?.useModelProxy ?? device?.useModelProxy ?? true;
          const sessionEndpoint = Object.prototype.hasOwnProperty.call(cleanedSettings, 'chatEndpointId')
            ? cleanedSettings.chatEndpointId
            : savedSettings?.chatEndpointId;
          const endpointId = useModelProxy ? sessionEndpoint || device?.chatEndpointId || undefined : undefined;
          const route = await discoverExplicitModelRoute(storage, {
            model: requestedModel, provider: requestedProvider, useModelProxy, endpointId,
          });
          const routeProvider = 'provider' in route ? normalizeProviderInput(route.provider) : null;
          const alternatives = route.availableModels.filter(model => model !== requestedModel);
          const unavailable = async (message: string) => {
            const hint = await getModelProxyAvailabilityHint(storage, requestedModel, requestedProvider, useModelProxy);
            return this.createErrorResult(`${message} The chat's model was not changed.${hint}` +
              (alternatives.length ? ` Available models: ${alternatives.join(', ')}.` : ''));
          };
          if (requireExactConnection) {
            if (routeProvider !== requestedProvider || !routeProvider) return unavailable('Account does not serve this provider and model.');
            const selected = await resolveUserModelConnection(storage, routeProvider, true, chatEndpointId, requestedModel, true);
            if (selected.id !== chatEndpointId) return unavailable('The selected account is unavailable.');
            admittedDeviceRoute = true;
          } else if (routeProvider && routeProvider !== 'codex') {
            try {
              await resolveUserModelConnection(storage, routeProvider, useModelProxy, endpointId, requestedModel, true);
            } catch {
              return unavailable(`No eligible ${routeProvider} connection could be selected for ${requestedModel}.`);
            }
            cleanedSettings.chatProvider = routeProvider as Provider;
            admittedDeviceRoute = true;
          } else if (!routeProvider && !keepsCodexPin) {
            return unavailable('reason' in route && route.reason === 'ambiguous_provider'
              ? `${requestedModel} is listed for multiple providers. Select a provider explicitly.`
              : `No eligible ${requestedProvider ? `${requestedProvider} ` : ''}account on this employee serves ${requestedModel}.`);
          }
        }
      } catch (error) {
        const reason = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim().slice(0, 200);
        console.warn(`[ChatTool] Could not verify ${requestedModel} for session ${sessionId}: ${reason}`);
        if (requireExactConnection || !keepsCodexPin) {
          return this.createErrorResult(
            `Could not verify eligibility for ${requestedModel} on this employee (${reason || 'unknown error'}). The chat's model was not changed.`
          );
        }
      }
    }

    try {
      if (requireExactConnection && !admittedDeviceRoute) return this.createErrorResult('Cannot confirm the selected model account.');
      // Mid-turn change: release the running turn on its old model before saving,
      // then continue the same chat on the new one.
      // The compaction window alone applies from the chat's next turn; it does not stop a running one.
      const interruptedTurn = changesModel && (isSessionActive(sessionId) || hasProviderInvocationOwnerForSession(sessionId));
      // Resolve the sender first, so a failed lookup leaves the running turn untouched.
      const sender = interruptedTurn
        ? (await this.getMessageAuthorMetadata(employeeId, context, sessionId)).author : null;
      if (interruptedTurn) {
        const stopNow = isRequestFromOutsideSession(sessionId, context);
        const release = await releaseProviderInvocationsForSession(sessionId, {
          reason: 'Chat model changed',
          disposition: 'continuing',
          stopNow,
        });
        if (!release.success) {
          return this.createErrorResult(release.failureCode === 'pending_tool_approval'
            ? 'Resolve the pending tool approval before changing this chat’s model. The model was not changed.'
            : `Could not stop the running turn to change the model: ${release.errors?.join('; ') || 'unknown error'}. The model was not changed.`);
        }
        if (stopNow) this.agentService.cancelActiveToolExecutions(sessionId, 'Chat model changed', context?.id);
      }
      await updateSessionProviderSettings(sessionPath, { ...cleanedSettings, ...compaction }, {
        requireSaved: true,
        modelConnectionSource: admittedDeviceRoute ? 'device' : undefined,
      });
      if (interruptedTurn) {
        const message = `${cleanedSettings.chatModel
          ? `The model is now ${cleanedSettings.chatModel}.` : 'The chat’s model was changed.'} Continue this chat’s remaining work.`;
        // These only label the card; the chat must continue even if a lookup fails.
        const [recipient, task] = await Promise.all([
          this.agentService.getAgent(employeeId, { skipProviderHydration: true }).catch(() => null),
          this.resolveTaskService()?.resolveTaskBySessionId(sessionId).catch(() => null),
        ]);
        const continued = await this.sendMessage(
          {
            action: 'send_message',
            employee_id: employeeId,
            session_id: sessionId,
            message,
            completion_mode: 'queued',
          } as SendMessageInput,
          context,
          buildTaskMessageReceipt(
            !sender || sender.role === 'operator' ? 'User' : sender.displayName,
            recipient?.name ?? employeeId,
            task?.ticketId,
            message
          )
        );
        if (continued.isError) {
          const detail = continued.content.find(item => item.type === 'text');
          return this.createErrorResult(
            `The chat's model was changed and its running turn was stopped, but the chat could not continue: ${
              detail?.type === 'text' ? detail.text : 'unknown error'}. Send it a message to continue.`
          );
        }
      }

      return {
        content: [
          {
            type: 'text',
            text: interruptedTurn
              ? `Provider settings updated for session ${sessionId}. The running turn was stopped and the chat continues on the new model.`
              : `Provider settings updated for session ${sessionId}.`,
          },
        ],
        isError: false,
        _meta: { sessionId, providerSettings: { ...cleanedSettings, ...compaction }, interruptedTurn },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ChatTool] Failed to update provider settings:', error);
      return this.createErrorResult(`Failed to update provider settings: ${message}`);
    }
  }

  private async setType(
    args: Extract<P1ChatInput, { action: 'set_type' }>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const resolved = this.resolveExistingSession(args.employee_id, args.session_id);
    if (!resolved) return this.createErrorResult('Chat not found.');
    const tasks = this.resolveTaskService();
    if (!tasks) return this.createErrorResult('Task settings are unavailable.');
    if (args.type !== 'chat' && args.type !== 'task')
      return this.createErrorResult('Choose Chat or Task.');
    const taskTool = new TaskTool(tasks, container.resolve(TaskWebhookService), container.resolve(EmployeeManagementService));
    const existing = await tasks.resolveTaskBySessionId(args.session_id);
    if (!existing && args.type === 'chat')
      return this.createSuccessResult({ action: 'set_type', success: true, type: 'chat' }, 'system', 'Chat settings saved.');
    const config = readSessionConfig(resolved.sessionPath);
    const metadata = existing ? { taskId: existing.id } : await tasks.ensureTaskForChatSession({
      sessionId: args.session_id,
      employeeId: args.employee_id,
      title: config?.title,
      requestedByEmail: config?.remoteAuth?.userEmail,
    });
    if (!metadata) return this.createErrorResult('Unable to link this chat to a task.');
    const result = await taskTool.execute({
      action: 'update', taskId: metadata.taskId, kind: args.type,
      ...(args.type === 'chat' ? { parentTaskId: null } : {}),
    }, context);
    if (result.isError) return result;
    const persisted = await tasks.getTaskForLifecycle(metadata.taskId);
    if (persisted?.kind !== args.type)
      return this.createErrorResult('Unable to verify the saved conversation type.');
    await patchSessionConfigFile(path.join(resolved.sessionPath, 'session-config.json'), () => ({
      taskId: metadata.taskId, updatedAt: new Date().toISOString(),
    }));
    emitEventToSession(args.session_id, { type: 'session_title_updated',
      ...(config?.title ? { title: config.title } : {}),
      taskId: metadata.taskId, taskListChanged: true, timestamp: new Date().toISOString() });
    return this.createSuccessResult({ action: 'set_type', success: true, type: args.type,
      task_id: metadata.taskId }, 'system', 'Chat settings saved.');
  }

  private sessionExists(sessionPath: string): boolean {
    if (!fs.existsSync(sessionPath)) return false;
    return hasSessionTimelineEntries(sessionPath) || isStagedHandoffSession(sessionPath);
  }
}
