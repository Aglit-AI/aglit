import type { ConversationSummary, SessionConversation } from '@aglit-ai/types';
import type { DurableTaskRun, DurableTaskRunState } from '../task/durable-task-runtime-store';

export type ConversationExecutionStatus =
  | 'running'
  | 'queued'
  | 'resuming'
  | 'interrupted'
  | 'blocked'
  | 'completed';

type ActiveSessionState = {
  status?: 'starting' | 'active' | 'paused' | 'stopped' | 'ended';
  hasPendingApproval?: boolean;
  awaitingUserMessage?: boolean;
  executionStatus?: ConversationExecutionStatus;
};

type SerializedActiveSessionState = {
  status: 'active' | 'paused' | 'stopped' | 'ended';
  hasPendingApproval: boolean;
  awaitingUserMessage: boolean;
  executionStatus: ConversationExecutionStatus;
};

export interface RecentConversationSummaryPayload {
  id: string;
  agentId: string;
  agentName: string;
  workspaceId?: string;
  title: string;
  lastActivity: string | Date;
  lastMessageActivity?: string;
  startTime?: string | Date;
  messageCount: number;
  toolExecutionCount: number;
  hasErrors: boolean;
  hasPendingApproval: boolean;
  awaitingUserMessage?: boolean;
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
  }>,
  durableRuns: readonly DurableTaskRun[] = []
): Map<string, SerializedActiveSessionState> => {
  const activeSessionMap = new Map<string, SerializedActiveSessionState>();

  for (const session of activeSessions) {
    if (!session.sessionId) {
      continue;
    }
    activeSessionMap.set(session.sessionId, {
      status: session.status === 'starting' ? 'active' : (session.status ?? 'active'),
      hasPendingApproval: session.hasPendingApproval ?? false,
      awaitingUserMessage: session.awaitingUserMessage ?? false,
      executionStatus:
        session.hasPendingApproval === true || session.awaitingUserMessage === true
          ? 'blocked'
          : session.status === 'stopped' || session.status === 'ended'
            ? 'completed'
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

export const serializeRecentConversationSummary = (
  conversation: SessionConversation | ConversationSummary,
  activeEntry?: ActiveSessionState
): RecentConversationSummaryPayload => {
  const fullConversation = conversation as unknown as Record<string, unknown>;
  const sessionContext =
    typeof fullConversation.sessionContext === 'object' && fullConversation.sessionContext !== null
      ? (fullConversation.sessionContext as Record<string, unknown>)
      : undefined;
  const workspaceId =
    typeof fullConversation.workspaceId === 'string' &&
    fullConversation.workspaceId.trim().length > 0
      ? fullConversation.workspaceId.trim()
      : typeof sessionContext?.workspaceId === 'string' &&
          sessionContext.workspaceId.trim().length > 0
        ? sessionContext.workspaceId.trim()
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

  let status: 'active' | 'paused' | 'completed' = 'completed';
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
  const executionStatus = activeEntry?.executionStatus ?? 'completed';
  const awaitingUserMessage = activeEntry?.awaitingUserMessage === true;
  const serializedSessionContext = sessionContext
    ? { ...sessionContext, executionStatus, awaitingUserMessage }
    : { executionStatus, awaitingUserMessage };

  return {
    id: conversation.id,
    agentId: conversation.agentId,
    agentName: conversation.agentName,
    ...(workspaceId ? { workspaceId } : {}),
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
    hasErrors: fullConversation.hasErrors === true,
    hasPendingApproval: activeEntry?.hasPendingApproval ?? false,
    awaitingUserMessage,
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

export const isCompletionProofVerifierAgentId = (agentId: string | null | undefined): boolean =>
  Boolean(
    agentId &&
      (agentId === 'completion-proof-verifier' || agentId.startsWith('completion-proof-verifier'))
  );

export const serializeRecentConversationSummaries = (
  conversations: Array<SessionConversation | ConversationSummary>,
  activeSessionMap: Map<string, SerializedActiveSessionState>
): RecentConversationSummaryPayload[] =>
  conversations
    .filter(
      conversation =>
        !isCompletionProofVerifierSessionId(conversation.id) &&
        !isCompletionProofVerifierAgentId(conversation.agentId)
    )
    .map(conversation =>
      serializeRecentConversationSummary(conversation, activeSessionMap.get(conversation.id))
    );
