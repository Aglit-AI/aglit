import { enrichTaskAssignmentSnapshot } from '../../../utils/taskAssignmentSignature';
import { useEffect, type Dispatch, type SetStateAction } from 'react';

import type {
  SessionConversation,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { isNativeApprovalPausedAction } from '@aglit-ai/types';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import {
  areConversationsEquivalent,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import type { SessionEvent } from './chatDialogStateHistory';
import { taskAssignmentAttention } from './taskAssignmentAttention';
import {
  areProviderSettingsEqual,
  buildMessageSignature,
  buildPausedActionFromPendingExecution,
  conversationToEvents,
  ensureDate,
  getUnprocessedSessionEventStartIndex,
  isExecuteToolsPendingExecution,
  isPendingApprovalExecution,
  isResolvedApprovalExecution,
  resolveExecuteToolsParentExecutionId,
} from './chatDialogStateHelpers';

const EVENT_REPLAY_BUDGET_MS = 5;

type SessionContextEntry = {
  sessionId: string;
  employeeId: string;
  agentName?: string;
  sessionPath?: string;
  startTime: Date;
  sessionContext?: SessionConversation['sessionContext'];
  title?: string;
};

export type UseSessionEventProcessorParams = {
  sessionId: string | null;
  deviceId?: string | null;
  currentSession: SessionConversation | null;
  authoritativeConversation: SessionConversation | null;
  authoritativeHydratedAt: number;
  storeSessionKey: string | null;
  employeeId: string | null | undefined;
  resolvedAgent: { id: string } | null;
  storeSessionEnded: boolean;
  storeSessionStopped: boolean;
  pendingToolApproval: SessionPausedAction | null;
  sessionIdRef: { current: string | null };
  initialSession: SessionConversation | null;
  processedEventCursorsRef: { current: Record<string, number> };
  liveProcessedEventBufferRef: { current: Record<string, Set<string>> };
  lastLiveEventSignatureRef: { current: Record<string, { signature: string; timestamp: number }> };
  serializeEvent: (event: { type: string }) => string | null;
  processStreamEventRef: {
    current: (
      event: { type: string },
      options: { sessionId: string; markAsActive?: boolean }
    ) => void;
  };
  storeActiveSession:
    | {
        pausedAction?: SessionPausedAction | null;
        hasPendingApproval?: boolean;
        status?: string;
      }
    | null
    | undefined;
  wasResolvedApproval: (approvalId: string) => boolean;
  resolvedApprovalVersion: number;
  setPendingToolApproval: Dispatch<SetStateAction<SessionPausedAction | null>>;
  isOpen: boolean;
  hydrateSession: (sessionId: string, options?: { force?: boolean }) => Promise<void>;
  pendingApprovalHydrationAttemptAtRef: { current: Record<string, number> };
  clearPausedAction: (sessionId: string) => void;
  sessionContextRef: { current: Record<string, SessionContextEntry> };
  sessionEventsRef: { current: Record<string, object[]> };
  setCurrentSession: Dispatch<SetStateAction<SessionConversation | null>>;
  /**
   * Coalesce live event processing into batches of at most one per this many ms.
   * Small dock cards set this so several visible chats streaming at once do not
   * each reprocess and re-render on every 50ms manager notification. Events are
   * never dropped: each batch processes everything after the stored cursor.
   */
  liveEventBatchMs?: number;
};

export const useSessionEventProcessor = (params: UseSessionEventProcessorParams) => {
  const {
    liveEventBatchMs = 0,
    sessionId,
    deviceId,
    currentSession,
    authoritativeConversation,
    authoritativeHydratedAt,
    storeSessionKey,
    employeeId,
    resolvedAgent,
    pendingToolApproval,
    sessionIdRef,
    initialSession,
    processedEventCursorsRef,
    liveProcessedEventBufferRef,
    lastLiveEventSignatureRef,
    serializeEvent,
    processStreamEventRef,
    storeActiveSession,
    wasResolvedApproval,
    resolvedApprovalVersion,
    setPendingToolApproval,
    isOpen,
    hydrateSession,
    pendingApprovalHydrationAttemptAtRef,
    clearPausedAction,
    sessionContextRef,
    sessionEventsRef,
    setCurrentSession,
  } = params;

  useEffect(() => {
    if (!sessionId) {
      return;
    }
    if (!isOpen) {
      delete processedEventCursorsRef.current[sessionId];
      delete liveProcessedEventBufferRef.current[sessionId];
      delete lastLiveEventSignatureRef.current[sessionId];
    }
  }, [isOpen, sessionId]);

  const targetSessionId = sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
  const targetEmployeeId = currentSession?.employeeId ?? employeeId ?? resolvedAgent?.id ?? null;

  useEffect(() => {
    if (!targetSessionId || !targetEmployeeId) {
      return;
    }

    let unsubscribed = false;
    const release =
      deviceId
        ? sessionEventsManager.retainSession(targetSessionId, targetEmployeeId, {
            deviceId,
          })
        : undefined;

    const ensureSubscription = () => {
      if (unsubscribed) {
        return;
      }

      if (!sessionEventsManager.isSubscribed(targetSessionId)) {
        sessionEventsManager
          .subscribeToSession(
            targetSessionId,
            targetEmployeeId,
            deviceId ? { deviceId, } : undefined
          )
          .catch(error => {
            console.warn('[ChatDialogController] Failed to subscribe to session events', {
              targetSessionId,
              targetEmployeeId,
              error,
            });
          });
      }
    };

    ensureSubscription();

    const interval = window.setInterval(() => {
      ensureSubscription();
    }, 30_000);

    return () => {
      unsubscribed = true;
      release?.();
      window.clearInterval(interval);
    };
  }, [targetSessionId, targetEmployeeId, deviceId]);

  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      return;
    }

    type BufferedEvents = Array<{ type: string }>;
    let replayTimer: ReturnType<typeof setTimeout> | null = null;
    let sourceEvents: BufferedEvents | undefined;
    let replay: { events: BufferedEvents; cursor: number; nextIndex: number } | null = null;

    const processPendingEvents = () => {
      replayTimer = null;
      const events = sessionEventsManager.getSessionEvents(targetSessionId) as BufferedEvents;
      if (sourceEvents && sourceEvents !== events) {
        // A replacement subscription owns a different buffer and cursor.
        replay = null;
        delete processedEventCursorsRef.current[targetSessionId];
      }
      sourceEvents = events.length ? events : undefined;
      if (!sourceEvents) return;

      if (!replay) {
        const cursor = sessionEventsManager.getEventCursor(targetSessionId);
        const processedCursor = processedEventCursorsRef.current[targetSessionId] ?? 0;
        const startIndex = getUnprocessedSessionEventStartIndex(
          sourceEvents.length,
          cursor,
          processedCursor > cursor ? 0 : processedCursor
        );
        if (startIndex === sourceEvents.length) return;
        // The manager mutates and trims its bounded buffer. Finish this snapshot
        // before reading again so arriving traffic cannot displace replay entries.
        replay = { events: sourceEvents.slice(startIndex), cursor, nextIndex: 0 };
      }

      const deadline = performance.now() + EVENT_REPLAY_BUDGET_MS;
      const { events: batch, cursor } = replay;
      const liveProcessed = liveProcessedEventBufferRef.current[targetSessionId];
      while (replay.nextIndex < batch.length) {
        const event = batch[replay.nextIndex++];
        const signature = liveProcessed?.size ? serializeEvent(event) : null;
        if (!signature || !liveProcessed?.has(signature)) {
          try {
            processStreamEventRef.current(event, { sessionId: targetSessionId });
          } catch (error) {
            console.warn(`⚠️ [Dialog] Failed to process event:`, error);
          }
        }
        if (performance.now() >= deadline) break;
      }

      const remaining = batch.length - replay.nextIndex;
      processedEventCursorsRef.current[targetSessionId] = cursor - remaining;
      if (!remaining) replay = null;
      if (remaining || sessionEventsManager.getEventCursor(targetSessionId) !== cursor) {
        scheduleReplay(0);
      }
    };

    const scheduleReplay = (delayMs: number) => {
      if (replayTimer === null) replayTimer = setTimeout(processPendingEvents, delayMs);
    };
    const unsubscribe = sessionEventsManager.subscribe(eventSessionId => {
      if (eventSessionId === targetSessionId) scheduleReplay(liveEventBatchMs);
    });
    scheduleReplay(0);

    return () => {
      // Resume from the last submitted event if the dialog subscribes again.
      if (replayTimer !== null) clearTimeout(replayTimer);
      unsubscribe();
      delete liveProcessedEventBufferRef.current[targetSessionId];
      delete lastLiveEventSignatureRef.current[targetSessionId];
    };
  }, [sessionId, initialSession?.id, storeSessionKey, liveEventBatchMs]);

  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? currentSession?.id ?? initialSession?.id ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      return;
    }

    if (pendingToolApproval?.status === 'pending' && wasResolvedApproval(pendingToolApproval.id)) {
      setPendingToolApproval(null);
    }

    // Only one effect may reconstruct pre-hydration tool waits. Mixing
    // snapshots across chats or replaying a decided ID after a clear can
    // otherwise alternate the approval and null until React aborts the dock.
    const approvalExecutionCandidates = [initialSession, authoritativeConversation, currentSession]
      .flatMap(chat => chat?.id === targetSessionId ? chat.toolExecutions ?? [] : []);
    const decidedIds = new Set<string>();
    for (const execution of approvalExecutionCandidates) {
      if (typeof execution.id === 'string' && execution.id.trim() && isResolvedApprovalExecution(execution)) {
        decidedIds.add(execution.id.trim());
      }
    }
    if (pendingToolApproval && decidedIds.has(pendingToolApproval.id.trim())) {
      setPendingToolApproval(previous => previous?.id === pendingToolApproval.id ? null : previous);
    }
    const storePausedAction = storeSessionKey === targetSessionId ? storeActiveSession?.pausedAction ?? null : null;
    const storePausedActionWasResolved = Boolean(storePausedAction && decidedIds.has(storePausedAction.id.trim()));
    if (storePausedAction && storePausedActionWasResolved) {
      clearPausedAction(targetSessionId);
      setPendingToolApproval(prev => (prev?.id === storePausedAction.id ? null : prev));
    }
    if (
      isNativeApprovalPausedAction(storePausedAction) &&
      !storePausedActionWasResolved &&
      storePausedAction.status === 'pending' &&
      !wasResolvedApproval(storePausedAction.id)
    ) {
      const normalizedStorePausedAction: SessionPausedAction = {
        ...storePausedAction,
        createdAt: ensureDate(storePausedAction.createdAt ?? Date.now()),
        ...(storePausedAction.updatedAt
          ? { updatedAt: ensureDate(storePausedAction.updatedAt) }
          : {}),
      };
      if (
        pendingToolApproval?.id !== normalizedStorePausedAction.id ||
        pendingToolApproval?.status !== normalizedStorePausedAction.status
      ) {
        setPendingToolApproval(normalizedStorePausedAction);
      }
      return;
    }
    if (storePausedAction?.type === 'manual') {
      setPendingToolApproval(previous =>
        previous?.sessionId === targetSessionId ? null : previous
      );
      // Manual input is authoritative. Falling through can resurrect a historical
      // tool approval and alternate it with null on every reconciliation render.
      return;
    }

    // Hydrated pausedAction is current approval state. Opening snapshots and tool
    // history can still contain the old pending receipt after a decision; falling
    // back to those records fights ChatDialog's authoritative clear on every render.
    if (
      authoritativeConversation?.id === targetSessionId &&
      Number.isFinite(authoritativeHydratedAt) &&
      authoritativeHydratedAt > 0
    ) {
      return;
    }

    // Do not displace a live wait with a different historical execution.
    if (pendingToolApproval?.status === 'pending' &&
        !decidedIds.has(pendingToolApproval.id.trim()) && !wasResolvedApproval(pendingToolApproval.id)) {
      return;
    }
    const pendingExecutionCandidates = (() => {
      const candidates = approvalExecutionCandidates;
      if (candidates.length <= 1) {
        return candidates;
      }
      const dedupedById = new Map<string, ToolExecutionRecord>();
      const withoutId: ToolExecutionRecord[] = [];
      for (const execution of candidates) {
        if (typeof execution.id === 'string' && execution.id.trim().length > 0) {
          // Current live records follow the opening snapshot and win for the same ID.
          dedupedById.set(execution.id, execution);
        } else {
          withoutId.push(execution);
        }
      }
      return [...dedupedById.values(), ...withoutId];
    })();
    const pendingExecutions = pendingExecutionCandidates.filter(execution => {
      if (!isPendingApprovalExecution(execution)) {
        return false;
      }
      if (typeof execution.id === 'string' && execution.id.trim().length > 0) {
        if (decidedIds.has(execution.id.trim()) || wasResolvedApproval(execution.id.trim())) {
          return false;
        }
      }
      const parentExecutionId = resolveExecuteToolsParentExecutionId(
        execution.metadata && typeof execution.metadata === 'object'
          ? (execution.metadata as Record<
              string,
              object | string | number | boolean | null | Date | undefined
            >)
          : null
      );
      if (parentExecutionId && (decidedIds.has(parentExecutionId) || wasResolvedApproval(parentExecutionId))) {
        return false;
      }
      return true;
    });
    const hasPendingApprovalHint = Boolean(
      storeActiveSession?.hasPendingApproval ||
      currentSession?.sessionContext?.hasPendingApproval ||
      initialSession?.sessionContext?.hasPendingApproval
    );

    if (pendingExecutions.length > 0) {
      const latestPendingExecution =
        [...pendingExecutions].reverse().find(isExecuteToolsPendingExecution) ??
        pendingExecutions[pendingExecutions.length - 1];
      const fallbackApproval = buildPausedActionFromPendingExecution({
        execution: latestPendingExecution,
        employeeId: employeeId ?? (currentSession?.id === targetSessionId ? currentSession.employeeId : undefined)
          ?? resolvedAgent?.id ?? 'root-agent',
        sessionId: targetSessionId,
      });
      if (
        fallbackApproval &&
        !wasResolvedApproval(fallbackApproval.id) &&
        (pendingToolApproval?.id !== fallbackApproval.id ||
          pendingToolApproval?.status !== fallbackApproval.status)
      ) {
        setPendingToolApproval(fallbackApproval);
        return;
      }
    }

    if (!hasPendingApprovalHint) {
      delete pendingApprovalHydrationAttemptAtRef.current[targetSessionId];
      return;
    }

    if (!isOpen) {
      return;
    }
    const now = Date.now();
    const lastAttemptAt = pendingApprovalHydrationAttemptAtRef.current[targetSessionId] ?? 0;
    if (now - lastAttemptAt < 4000) {
      return;
    }
    pendingApprovalHydrationAttemptAtRef.current[targetSessionId] = now;
    void hydrateSession(targetSessionId, { force: true });
  }, [
    pendingToolApproval,
    storeActiveSession?.pausedAction,
    storeActiveSession?.hasPendingApproval,
    currentSession?.toolExecutions,
    authoritativeConversation,
    authoritativeHydratedAt,
    currentSession?.sessionContext?.hasPendingApproval,
    currentSession?.id,
    currentSession?.employeeId,
    employeeId,
    sessionId,
    initialSession?.id,
    initialSession?.toolExecutions,
    initialSession?.sessionContext?.hasPendingApproval,
    storeSessionKey,
    pendingToolApproval?.id,
    pendingToolApproval?.status,
    resolvedApprovalVersion,
    wasResolvedApproval,
    hydrateSession,
    isOpen,
  ]);

  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    const pausedApprovalId = storeActiveSession?.pausedAction?.id ?? null;
    if (!targetSessionId || !pausedApprovalId) {
      return;
    }
    if (!wasResolvedApproval(pausedApprovalId)) {
      return;
    }
    clearPausedAction(targetSessionId);
    setPendingToolApproval(prev => (prev?.id === pausedApprovalId ? null : prev));
  }, [
    clearPausedAction,
    initialSession?.id,
    pendingToolApproval?.id,
    resolvedApprovalVersion,
    sessionId,
    storeActiveSession?.pausedAction?.id,
    storeSessionKey,
    wasResolvedApproval,
  ]);

  const sharedConversationSessionId =
    sessionId ?? initialSession?.id ?? storeSessionKey ?? currentSession?.id ?? null;
  const sharedConversation = useSessionConversationStore(state =>
    sharedConversationSessionId ? (state.conversations[sharedConversationSessionId] ?? null) : null
  );

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    for (const tool of sharedConversation?.toolExecutions ?? []) {
      const notification = taskAssignmentAttention(tool);
      if (notification)
        window.dispatchEvent(new CustomEvent('aglit:task-notification', { detail: notification }));
    }
  }, [isOpen, sharedConversation]);

  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      return;
    }

    if (!sharedConversation) {
      return;
    }

    const localMessageCount = currentSession?.messages?.length ?? 0;
    const sharedMessageCount = sharedConversation.messages?.length ?? 0;
    const localToolCount = currentSession?.toolExecutions?.length ?? 0;
    const sharedToolCount = sharedConversation.toolExecutions?.length ?? 0;
    const providerSettingsChanged = !areProviderSettingsEqual(
      sharedConversation.sessionContext?.providerSettings,
      currentSession?.sessionContext?.providerSettings
    );

    const localTotal = localMessageCount + localToolCount;
    const sharedTotal = sharedMessageCount + sharedToolCount;

    if (currentSession?.id === targetSessionId && sharedTotal < localTotal) {
      return;
    }

    if (currentSession?.id === targetSessionId) {
      const sharedSignatures = new Set(
        (sharedConversation.messages ?? []).map(message => buildMessageSignature(message))
      );
      const localHasExtraMessages = (currentSession.messages ?? []).some(
        message => !sharedSignatures.has(buildMessageSignature(message))
      );
      if (localHasExtraMessages) {
        return;
      }
    }

    if (
      currentSession?.id === targetSessionId &&
      sharedTotal === localTotal &&
      !providerSettingsChanged &&
      areConversationsEquivalent(currentSession, sharedConversation)
    ) {
      return;
    }

    sessionContextRef.current[targetSessionId] = {
      sessionId: targetSessionId,
      employeeId: sharedConversation.employeeId,
      agentName: sharedConversation.agentName,
      sessionPath: sharedConversation.sessionPath ?? '',
      startTime: sharedConversation.startTime,
      sessionContext: sharedConversation.sessionContext,
      title: sharedConversation.title,
    };
    const existingEvents = sessionEventsRef.current[targetSessionId];
    if (!existingEvents || existingEvents.length === 0 || currentSession?.id !== targetSessionId) {
      sessionEventsRef.current[targetSessionId] = conversationToEvents(sharedConversation);
    } else {
      // Preserve live events while upgrading their persisted snapshots. Otherwise the
      // next event rebuild restores stale presentation after the store was enriched.
      const sharedTools = new Map(
        (sharedConversation.toolExecutions ?? []).map(tool => [tool.id, tool])
      );
      sessionEventsRef.current[targetSessionId] = (existingEvents as SessionEvent[]).map(event => {
        if (event.kind !== 'tool_snapshot') return event;
        const sharedTool = sharedTools.get(event.record.id);
        const enriched = sharedTool
          ? enrichTaskAssignmentSnapshot(event.record, sharedTool)
          : event.record;
        return enriched === event.record ? event : { ...event, record: enriched };
      });
    }

    setCurrentSession(sharedConversation);
  }, [
    sessionId,
    initialSession?.id,
    storeSessionKey,
    sharedConversation,
    sharedConversationSessionId,
    currentSession,
    setCurrentSession,
  ]);
};
