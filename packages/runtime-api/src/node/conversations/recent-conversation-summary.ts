import type { ConversationSummary, SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import type { DurableTaskRun, DurableTaskRunState } from '../tasks/durable-task-runtime-store';

export type ConversationExecutionStatus =
  | 'running'
  | 'queued'
  | 'resuming'
  | 'interrupted'
  | 'unfinished'
  | 'blocked'
  | 'completed';

type ActiveSessionState = {
  status?: 'starting' | 'active' | 'paused' | 'stopped' | 'ended';
  hasPendingApproval?: boolean;
  awaitingUserMessage?: boolean;
  blockingReason?: string;
  executionStatus?: ConversationExecutionStatus;
};

type SerializedActiveSessionState = {
  status: 'active' | 'paused' | 'stopped' | 'ended';
  hasPendingApproval: boolean;
  awaitingUserMessage: boolean;
  blockingReason?: string;
  executionStatus: ConversationExecutionStatus;
};

export interface RecentConversationSummaryPayload {
  id: string;
  employeeId: string;
  agentName: string;
  title: string;
  lastActivity: string | Date;
  lastMessageActivity?: string;
  startTime?: string | Date;
  messageCount: number;
  toolExecutionCount: number;
  hasErrors: boolean;
  hasPendingApproval: boolean;
  awaitingUserMessage?: boolean;
  blockingReason?: string;
  pausedAction?: unknown;
  preview?: string;
  status: 'active' | 'paused' | 'completed';
  executionStatus: ConversationExecutionStatus;
  sessionContext?: Record<string, unknown>;
}

const toIsoIfDate = (value: unknown): string | Date => {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return typeof value === 'string' ? value : new Date().toISOString();
};

export const buildActiveSessionStateMap = (
  activeSessions: Array<{
    sessionId?: string | null;
    status?: 'starting' | 'active' | 'stopped' | 'ended';
    hasPendingApproval?: boolean;
    awaitingUserMessage?: boolean;
    pausedAction?: SessionPausedAction | null;
  }>,
  durableRuns: readonly DurableTaskRun[] = []
): Map<string, SerializedActiveSessionState> => {
  const activeSessionMap = new Map<string, SerializedActiveSessionState>();

  for (const session of activeSessions) {
    if (!session.sessionId) {
      continue;
    }
    const action = session.pausedAction;
    let blockingReason: string | undefined;
    if (action?.status === 'pending' && session.awaitingUserMessage) {
      blockingReason = action.userInputRequest?.questions.map(question => question.question.trim()).filter(Boolean).join('\n') || action.message;
    } else if (action?.status === 'pending' && session.hasPendingApproval) {
      blockingReason = action.tool?.arguments.sensitive_text === true
        ? 'Approval required'
        : action.approvalRequest || action.message || action.permission?.description;
    }
    activeSessionMap.set(session.sessionId, {
      status: session.status === 'starting' ? 'active' : (session.status ?? 'active'),
      hasPendingApproval: session.hasPendingApproval ?? false,
      awaitingUserMessage: session.awaitingUserMessage ?? false,
      ...(blockingReason ? { blockingReason } : {}),
      // A resident Codex process stays registered as stopped and awaiting a message after
      // its turn completes; that is a finished turn, not a chat blocked on someone.
      // A pending question still blocks after the turn ends.
      executionStatus:
        session.hasPendingApproval === true ||
        (session.awaitingUserMessage === true && action?.status === 'pending')
          ? 'blocked'
          : session.status === 'stopped' || session.status === 'ended'
            ? 'completed'
            : session.awaitingUserMessage === true
              ? 'blocked'
              : 'running',
    });
  }

  const latestDurableRunBySession = new Map<string, DurableTaskRun>();
  for (const run of durableRuns) {
    const sessionId = run.sessionId?.trim();
    if (!sessionId || sessionId.startsWith('proof-verifier-')) continue;
    if (!isNonTerminalDurableState(run.state)) continue;
    const current = latestDurableRunBySession.get(sessionId);
    if (!current || run.updatedAt > current.updatedAt) {
      latestDurableRunBySession.set(sessionId, run);
    }
  }

  for (const [sessionId, run] of latestDurableRunBySession) {
    const liveEntry = activeSessionMap.get(sessionId);
    if (
      liveEntry &&
      liveEntry.executionStatus !== 'completed' &&
      (run.state === 'starting' || run.state === 'running')
    )
      continue;
    const executionStatus = durableExecutionStatus(run);
    activeSessionMap.set(sessionId, {
      status: executionStatus === 'blocked' ? 'paused' : 'active',
      hasPendingApproval: liveEntry?.hasPendingApproval ?? false,
      awaitingUserMessage: liveEntry?.awaitingUserMessage ?? false,
      ...(liveEntry?.blockingReason ? { blockingReason: liveEntry.blockingReason } : {}),
      executionStatus,
    });
  }

  return activeSessionMap;
};

const isNonTerminalDurableState = (state: DurableTaskRunState): boolean =>
  state === 'waiting' || state === 'starting' || state === 'running' || state === 'paused';

const durableExecutionStatus = (
  run: DurableTaskRun
): Exclude<ConversationExecutionStatus, 'running' | 'completed'> => {
  if (run.state === 'paused') return 'blocked';
  if (run.state === 'waiting') {
    return run.attempt > 0 || run.startedAt !== null ? 'resuming' : 'queued';
  }
  return 'interrupted';
};

/**
 * A turn that ended while its own todo list still has unresolved items stopped short
 * of its plan. Every summary path reports it as unfinished, never completed. It is not
 * interrupted: the provider ended the turn normally.
 */
export const resolveTodoAwareExecutionStatus = (
  nominal: ConversationExecutionStatus,
  sessionContext: Record<string, unknown> | undefined
): { executionStatus: ConversationExecutionStatus; unfinished: boolean; failureReason?: string } => {
  if (nominal === 'completed' && sessionContext?.latestTurnFailed === true) {
    return { executionStatus: 'blocked', unfinished: false, failureReason: 'The latest provider turn failed.' };
  }
  const todoSummary = sessionContext?.todoSummary as { unresolved?: number } | undefined;
  const unfinished = nominal === 'completed' && (todoSummary?.unresolved ?? 0) > 0;
  return { executionStatus: unfinished ? 'unfinished' : nominal, unfinished };
};

export const serializeRecentConversationSummary = (
  conversation: SessionConversation | ConversationSummary,
  activeEntry?: ActiveSessionState
): RecentConversationSummaryPayload => {
  const fullConversation = conversation as unknown as Record<string, unknown>;
  const sessionContext =
    typeof fullConversation.sessionContext === 'object' && fullConversation.sessionContext !== null
      ? (fullConversation.sessionContext as Record<string, unknown>)
      : undefined;
  const lastMessageActivityRaw =
    fullConversation.lastMessageActivity ?? sessionContext?.lastMessageActivity;
  const lastMessageActivity =
    typeof lastMessageActivityRaw === 'number'
      ? new Date(lastMessageActivityRaw)
      : typeof lastMessageActivityRaw === 'string'
        ? new Date(lastMessageActivityRaw)
        : lastMessageActivityRaw instanceof Date
          ? lastMessageActivityRaw
          : undefined;

  const nativeActive = sessionContext?.latestTurnFailed !== true && sessionContext?.nativeHistory === true && fullConversation.status === 'active';
  const unownedTaskTurn = !activeEntry && nativeActive && sessionContext?.nativeSelected === true &&
    typeof sessionContext.taskId === 'string' &&
    ((sessionContext.todoSummary as { unresolved?: number } | undefined)?.unresolved ?? 0) > 0;
  let status: 'active' | 'paused' | 'completed' = unownedTaskTurn ? 'paused' :
    !activeEntry && nativeActive ? 'active' : 'completed';
  if (activeEntry?.status === 'active' || activeEntry?.status === 'starting') {
    // Approval is an active provider state. The separate hasPendingApproval/pausedAction fields
    // render the approval card without making the chat look stopped.
    status = 'active';
  } else if (activeEntry?.status === 'paused') {
    status = 'paused';
  }
  if (activeEntry?.status === 'stopped' && activeEntry.awaitingUserMessage === true) {
    status = 'paused';
  }
  const nominalExecutionStatus = activeEntry?.executionStatus ??
    (unownedTaskTurn ? 'interrupted' : nativeActive && !activeEntry ? 'running' : 'completed');
  const { executionStatus, unfinished, failureReason } = resolveTodoAwareExecutionStatus(nominalExecutionStatus, sessionContext);
  if (unfinished || failureReason) status = 'paused';
  const awaitingUserMessage = activeEntry?.awaitingUserMessage === true;
  const serializedSessionContext = sessionContext
    ? { ...Object.fromEntries(Object.entries(sessionContext).filter(([key]) => key !== 'workspaceId')), executionStatus, awaitingUserMessage,
        ...(failureReason ? { providerTurnError: failureReason } : {}) }
    : { executionStatus, awaitingUserMessage };

  return {
    id: conversation.id,
    employeeId: conversation.employeeId,
    agentName: conversation.agentName,
    title: conversation.title,
    lastActivity: toIsoIfDate(conversation.lastActivity),
    ...(lastMessageActivity && !Number.isNaN(lastMessageActivity.getTime())
      ? { lastMessageActivity: lastMessageActivity.toISOString() }
      : {}),
    ...(fullConversation.startTime ? { startTime: toIsoIfDate(fullConversation.startTime) } : {}),
    messageCount:
      typeof fullConversation.messageCount === 'number'
        ? fullConversation.messageCount
        : 'messages' in fullConversation &&
            Array.isArray((conversation as SessionConversation).messages)
          ? (conversation as SessionConversation).messages.length
          : 0,
    toolExecutionCount:
      typeof fullConversation.toolExecutionCount === 'number'
        ? fullConversation.toolExecutionCount
        : 'toolExecutions' in fullConversation &&
            Array.isArray((conversation as SessionConversation).toolExecutions)
          ? (conversation as SessionConversation).toolExecutions.length
          : 0,
    hasErrors: Boolean(failureReason) || fullConversation.hasErrors === true,
    hasPendingApproval: activeEntry?.hasPendingApproval ?? false,
    awaitingUserMessage,
    ...(failureReason ? { blockingReason: failureReason } : {}),
    ...(executionStatus === 'blocked' && activeEntry?.blockingReason ? { blockingReason: activeEntry.blockingReason } : {}),
    ...(fullConversation.pausedAction ? { pausedAction: fullConversation.pausedAction } : {}),
    ...(typeof fullConversation.preview === 'string' ? { preview: fullConversation.preview } : {}),
    status,
    executionStatus,
    sessionContext: serializedSessionContext,
  };
};

export const isCompletionProofVerifierSessionId = (
  sessionId: string | null | undefined
): boolean =>
  Boolean(
    sessionId &&
      (sessionId.startsWith('proof-verifier-') ||
        sessionId.startsWith('deploy-mcp-canary-') ||
        sessionId === 'resume-helper')
  );

export const isCompletionProofVerifierEmployeeId = (employeeId: string | null | undefined): boolean =>
  Boolean(
    employeeId &&
      (employeeId === 'completion-proof-verifier' || employeeId.startsWith('completion-proof-verifier'))
  );

export const serializeRecentConversationSummaries = (
  conversations: Array<SessionConversation | ConversationSummary>,
  activeSessionMap: Map<string, SerializedActiveSessionState>
): RecentConversationSummaryPayload[] =>
  conversations
    .filter(
      conversation =>
        !isCompletionProofVerifierSessionId(conversation.id) &&
        !isCompletionProofVerifierEmployeeId(conversation.employeeId)
    )
    .map(conversation =>
      serializeRecentConversationSummary(conversation, activeSessionMap.get(conversation.id))
    );
