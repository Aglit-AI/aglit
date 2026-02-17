import type { SessionPausedAction } from '@aglit-ai/types';

type StreamEventLike = {
  type?: unknown;
  data?: unknown;
};

type SelectPendingApprovalCandidateParams = {
  agentId: string;
  sessionId?: string | null;
  currentPausedAction?: SessionPausedAction | null;
  storePausedAction?: SessionPausedAction | null;
  bufferedEvents?: StreamEventLike[];
  isResolvedApproval?: (id: string) => boolean;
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

export const selectPendingApprovalCandidate = ({
  currentPausedAction,
  storePausedAction,
  bufferedEvents = [],
  isResolvedApproval = () => false,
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

  return null;
};
