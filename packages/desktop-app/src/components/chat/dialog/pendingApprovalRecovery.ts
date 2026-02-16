import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';

type StreamEventLike = {
  type?: unknown;
  data?: unknown;
};

type SelectPendingApprovalCandidateParams = {
  agentId: string;
  sessionId?: string | null;
  currentPausedAction?: SessionPausedAction | null;
  storePausedAction?: SessionPausedAction | null;
  toolExecutions?: ToolExecutionRecord[];
  bufferedEvents?: StreamEventLike[];
  isResolvedApproval?: (id: string) => boolean;
  allowToolExecutionFallback?: boolean;
};

const toDate = (value: unknown): Date => {
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
};

const toPausedAction = (candidate: unknown): SessionPausedAction | null => {
  if (!candidate || typeof candidate !== 'object') {
    return null;
  }
  const raw = candidate as Partial<SessionPausedAction> & Record<string, unknown>;
  if (typeof raw.id !== 'string' || raw.id.trim().length === 0) {
    return null;
  }
  const status = raw.status;
  if (status !== 'pending' && status !== 'approved' && status !== 'rejected') {
    return null;
  }
  if (typeof raw.agentId !== 'string' || raw.agentId.trim().length === 0) {
    return null;
  }
  return {
    ...(raw as SessionPausedAction),
    id: raw.id.trim(),
    createdAt: toDate(raw.createdAt),
    updatedAt: raw.updatedAt ? toDate(raw.updatedAt) : undefined,
  };
};

const toPendingPausedAction = (
  candidate: unknown,
  isResolvedApproval: (id: string) => boolean,
  localResolvedIds?: Set<string>
): SessionPausedAction | null => {
  const action = toPausedAction(candidate);
  if (!action || action.status !== 'pending') {
    return null;
  }
  if (localResolvedIds?.has(action.id)) {
    return null;
  }
  if (isResolvedApproval(action.id)) {
    return null;
  }
  return action;
};

const extractPausedActionId = (candidate: unknown): string | null => {
  if (!candidate || typeof candidate !== 'object') {
    return null;
  }
  const rawId = (candidate as Record<string, unknown>).id;
  if (typeof rawId !== 'string') {
    return null;
  }
  const trimmed = rawId.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const requiresApproval = (execution: ToolExecutionRecord): boolean =>
  execution.requiresApproval === true ||
  execution.approvalStatus === 'pending' ||
  (execution.metadata as Record<string, unknown> | undefined)?.requiresApproval === true;

export const buildPendingApprovalFromExecution = ({
  execution,
  agentId,
  sessionId,
  isResolvedApproval,
}: {
  execution: ToolExecutionRecord;
  agentId: string;
  sessionId?: string | null;
  isResolvedApproval: (id: string) => boolean;
}): SessionPausedAction | null => {
  if (execution.hiddenFromConversation === true) {
    return null;
  }
  if (!requiresApproval(execution) || execution.approvalStatus !== 'pending') {
    return null;
  }
  if (typeof execution.id !== 'string' || execution.id.trim().length === 0) {
    return null;
  }
  const executionId = execution.id.trim();
  if (isResolvedApproval(executionId)) {
    return null;
  }

  const metadata =
    execution.metadata && typeof execution.metadata === 'object'
      ? (execution.metadata as Record<string, unknown>)
      : {};
  const args =
    execution.arguments && typeof execution.arguments === 'object'
      ? (execution.arguments as Record<string, unknown>)
      : {};
  const approvalRequest =
    typeof args.x_aglit_ai_approval_request === 'string' &&
    args.x_aglit_ai_approval_request.trim().length > 0
      ? args.x_aglit_ai_approval_request.trim()
      : undefined;
  const resolvedId =
    typeof metadata.resolvedToolId === 'string' ? metadata.resolvedToolId : undefined;
  const message = typeof metadata.message === 'string' ? metadata.message : undefined;
  const windowId =
    typeof metadata.windowId === 'string' || typeof metadata.windowId === 'number'
      ? String(metadata.windowId)
      : undefined;

  return {
    id: executionId,
    type: 'tool',
    status: 'pending',
    createdAt: toDate(execution.timestamp),
    agentId,
    sessionId: sessionId ?? undefined,
    tool: {
      name: execution.toolName,
      displayName: execution.displayName,
      resolvedId,
      arguments: args,
    },
    message,
    approvalRequest,
    appId: typeof metadata.appId === 'string' ? metadata.appId : undefined,
    appName: typeof metadata.appName === 'string' ? metadata.appName : undefined,
    windowId,
    windowName: typeof metadata.windowName === 'string' ? metadata.windowName : undefined,
    appIcon: typeof metadata.appIcon === 'string' ? metadata.appIcon : undefined,
  };
};

export const selectPendingApprovalCandidate = ({
  agentId,
  sessionId,
  currentPausedAction,
  storePausedAction,
  toolExecutions = [],
  bufferedEvents = [],
  isResolvedApproval = () => false,
  allowToolExecutionFallback = true,
}: SelectPendingApprovalCandidateParams): SessionPausedAction | null => {
  const resolvedIdsFromEvents = new Set<string>();
  for (let index = bufferedEvents.length - 1; index >= 0; index -= 1) {
    const event = bufferedEvents[index];
    const type = typeof event?.type === 'string' ? event.type.trim().toLowerCase() : '';
    if (type !== 'paused_action_resolved') {
      continue;
    }
    const resolvedId = extractPausedActionId(event.data);
    if (resolvedId) {
      resolvedIdsFromEvents.add(resolvedId);
    }
  }

  const currentCandidate = toPendingPausedAction(
    currentPausedAction,
    isResolvedApproval,
    resolvedIdsFromEvents
  );
  if (currentCandidate) {
    return currentCandidate;
  }

  const storeCandidate = toPendingPausedAction(
    storePausedAction,
    isResolvedApproval,
    resolvedIdsFromEvents
  );
  if (storeCandidate) {
    return storeCandidate;
  }

  for (let index = bufferedEvents.length - 1; index >= 0; index -= 1) {
    const event = bufferedEvents[index];
    const type = typeof event?.type === 'string' ? event.type.trim().toLowerCase() : '';
    if (type !== 'paused_action_created') {
      continue;
    }
    const candidate = toPendingPausedAction(event.data, isResolvedApproval, resolvedIdsFromEvents);
    if (candidate) {
      return candidate;
    }
  }

  if (allowToolExecutionFallback) {
    const isResolved = (id: string): boolean => {
      return resolvedIdsFromEvents.has(id) || isResolvedApproval(id);
    };
    for (let index = toolExecutions.length - 1; index >= 0; index -= 1) {
      const execution = toolExecutions[index];
      const candidate = buildPendingApprovalFromExecution({
        execution,
        agentId,
        sessionId,
        isResolvedApproval: isResolved,
      });
      if (candidate) {
        return candidate;
      }
    }
  }

  return null;
};
