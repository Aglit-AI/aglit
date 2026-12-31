import { useCallback, useEffect, useRef } from 'react';

import type { Provider, SessionConversation, SessionMessage } from '@aglit-ai/types';

import { saveChatModelSelection } from '../shared/ChatModelPicker';
import { createRemoteChatWithReplay, runtimeAPI } from '../../../api/runtime-api';
import { isPrivateNativeRuntimeView, mobileNativeRuntimeBridge } from '../../../api/private-native-runtime';
import { typedApi } from '../../../api/desktop-api';
import { getUserNotificationPreferences } from '../../../config/notificationPreferences';
import analyticsService from '../../../analytics';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import { sseSubscriptionManager } from '../../../hooks/internal/sseSubscriptionManager';
import { ProviderInvocationHttpError } from '../../../hooks/useProviderInvocationStream';
import { scopedConversationKey, useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import {
  buildRecordedUserMessage,
  resolveTurnId,
  resolveCompletedSessionSendGates,
  resolveChatSendText,
} from './chatInputSessionActivity';
import { resolveInvocationEmployeeId, resolveSessionActionEmployeeId } from './resolveInvocationEmployeeId';
import { resolveSessionActionDeviceId } from './resolveSessionActionDeviceId';
import { streamSessionProviderInvocation } from './streamSessionProviderInvocation';
import { resolveRuntimeChatConversation } from './runtimeChatResponse';
import { classifySendRefusal, DELIVERY_UNCONFIRMED, notifyChatSendFailure, SEND_REFUSED_BY_ROLE_REASON } from '../shared/chatSendFailure';

// A send that fails in transport (dropped connection, network change, release swap,
// busy gateway) is re-posted with the same message ID. The owning device recognizes
// an accepted ID and reattaches to that turn instead of starting a second one.
const SEND_REATTACH_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];
const TRANSIENT_SEND_FAILURE =
  /failed to fetch|load failed|network ?error|network request failed|net::err_|timed out|connection (?:reset|closed)|switching releases|service (?:busy|unavailable)|temporarily unavailable/i;
const isTransientSendFailure = (error: unknown): boolean =>
  (error instanceof ProviderInvocationHttpError && [408, 425, 429, 502, 503, 504].includes(error.status)) ||
  (error instanceof Error &&
    (error.name === 'TypeError' || error.name === 'TimeoutError' || TRANSIENT_SEND_FAILURE.test(error.message)));
const waitUnlessAborted = (ms: number, signal: AbortSignal) =>
  new Promise<void>(resolve => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });

export const useChatInputStream = (
  runtime: any,
  effectiveStreamPreferences: {
    app: boolean;
    desktop: boolean;
    browser: boolean;
    terminal: boolean;
  },
  queueMessageToSession: (text: string, options: any) => Promise<boolean>
) => {
  const {
    resolvedAgent,
    employeeId,
    currentSession,
    hydrateSession,
    processStreamEvent,
    sessionId,
    forkedFromSessionId,
    initialSession,
    normalizeSessionId,
    showError,
    isConnectionDegraded,
    sessionApiConfig,
    draftWorkingDirectory,
    draftModel,
    onTurnStarted,
    clearLiveStream,
    clearStopLatch,
    initializeSessionFromConversation,
    effectiveModel,
    resolvedApiAgent,
    markSessionActive,
    updateAwaitingUserMessageState,
    providerQuotaDialog,
    providerQuotaDialogOpen,
    promoteSketchAttachmentStreams,
    setProviderQuotaDialog,
    setProviderQuotaDialogOpen,
    sessionIdRef,
    awaitingUserMessageRef,
    hiddenUntilUserMessageRef,
    pendingToolApproval,
    storeActiveSession,
    streamingOutput,
    streamingBufferRef,
    liveStreamsRunning,
    sessionEndedRef,
    isSendingRef,
    activateStopLatch,
    setLoading,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setErrorBanner,
    setMessage,
    setCurrentSession,
    removeMessageFromSessionEvents,
    setLocallyAborted,
    normalizedSessionContext,
    setSessionId,
    hydratedSessionsRef,
    setForkedFromSessionId,
    forkHydratedRef,
    clearLocalStoppedSession,
    activeStreamControllerRef,
    pendingClientMessagesRef,
    updateStreamingOutput,
    serializeEvent,
    liveProcessedEventBufferRef,
    sessionContextRef,
    activeStreamIdRef,
    retryBackoffSessionsRef,
    normalizeProviderInput,
    deviceId,
    conversationScope,
  } = runtime;

  // A new composer can reuse the same component before initialization completes.
  const pendingInit = useRef(0);
  useEffect(() => () => { pendingInit.current++; }, [deviceId, employeeId, sessionId]);

  // Load this while the user composes, rather than beginning the account request
  // only after Send. Concurrent composers share the same in-flight lookup.
  useEffect(() => {
    if (sessionApiConfig?.buildInitSessionPath && !isPrivateNativeRuntimeView()) {
      void getUserNotificationPreferences();
    }
  }, [sessionApiConfig?.buildInitSessionPath]);

  const handleStream = useCallback(
    async (payload: {
      message: string;
      suppressUserMessageLog?: boolean;
      recordUserMessage?: boolean;
      attachments?: any[] | null;
      voiceMode?: boolean;
      clientMessageId?: string;
      onDeliveryFailure?: () => void;
    }) => {
      const feTimingStart = performance.now();
      console.log(`⏱️ [FE:TIMING] handleStream started at ${new Date().toISOString()}`);

      const {
        message: userMessage,
        suppressUserMessageLog = false,
        recordUserMessage = true,
        attachments,
        voiceMode = false,
        clientMessageId: requestedClientMessageId,
        onDeliveryFailure,
      } = payload;
      let deliveryFailureReported = false;
      let rollbackLocalTurn: (() => void) | undefined;
      // With a reason, the chat's composer shows it below its input ("Not sent"); a toast is
      // the fallback when no composer for that chat is on screen. Paths that hand the message
      // to the queue pass no reason here because the queue reports its own.
      const reportDeliveryFailure = (
        failure?: { reason: string; unconfirmed?: boolean; sessionId?: string | null; employeeId?: string | null }
      ) => {
        if (deliveryFailureReported) return;
        deliveryFailureReported = true;
        rollbackLocalTurn?.();
        onDeliveryFailure?.();
        if (!failure) return;
        const shown = notifyChatSendFailure({
          sessionId: failure.sessionId ?? sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null,
          employeeId: failure.employeeId ?? currentSession?.employeeId ?? employeeId ?? null,
          deviceId: deviceId ?? null,
        }, failure.reason, failure.unconfirmed);
        if (!shown) showError(failure.reason);
      };
      const trimmed = resolveChatSendText(userMessage, Boolean(attachments?.length));
      if (!trimmed) {
        return;
      }

      if (recordUserMessage !== false) {
        if (providerQuotaDialog) setProviderQuotaDialog(null);
        if (providerQuotaDialogOpen) setProviderQuotaDialogOpen(false);
      }

      const activeSessionId =
        sessionIdRef.current ?? sessionId ?? currentSession?.id ?? initialSession?.id ?? null;
      const isScopedRemoteContext = runtimeAPI.hasScopedRemoteContext();
      const invocationDeviceId = resolveSessionActionDeviceId(
        activeSessionId
          ? useSessionConversationStore
              .getState()
              .getConversation(activeSessionId, conversationScope)
          : null,
        currentSession?.id === activeSessionId ? currentSession : null,
        deviceId
      );
      const isPublicRemoteContext = runtimeAPI.isSharedRemoteContext() || isScopedRemoteContext;
      if (isPublicRemoteContext && activeSessionId && !invocationDeviceId) {
        reportDeliveryFailure({ reason: 'The computer for this chat could not be resolved.' });
        return;
      }
      const isKnownEndedSession = Boolean(
        activeSessionId && useSessionStreamingStore.getState().endedSessions[activeSessionId]
      );
      const isKnownStoppedSession = Boolean(
        activeSessionId && storeActiveSession?.status === 'stopped'
      );
      const completedSessionSendGates = resolveCompletedSessionSendGates({
        sessionEnded: isKnownEndedSession,
        sessionStopped: isKnownStoppedSession,
        sendInFlight: isSendingRef.current,
        sessionStreaming: Boolean(
          storeActiveSession &&
          (storeActiveSession.isStreaming || storeActiveSession.hasPendingApproval)
        ),
        pendingApproval: runtime.shouldQueueTextInputForPendingApproval(
          pendingToolApproval?.status
        ),
      });
      if ((isKnownEndedSession || isKnownStoppedSession) && activeSessionId) {
        const turnEmployeeId = resolveSessionActionEmployeeId(
          activeSessionId,
          useSessionConversationStore.getState().getConversation(activeSessionId, conversationScope),
          currentSession,
          null
        );
        if (turnEmployeeId)
          rollbackLocalTurn = sseSubscriptionManager.beginLocalTurn(activeSessionId, turnEmployeeId);
        // Completion can reach the UI before the previous request's finally block and persisted
        // provider lease finish releasing. A follow-up is a new turn, so an ended session must not
        // inherit those transient busy gates and fall into the active-session queue.
        isSendingRef.current = completedSessionSendGates.sendInFlight;
        clearLocalStoppedSession(activeSessionId);
        awaitingUserMessageRef.current[activeSessionId] = false;
        hiddenUntilUserMessageRef.current[activeSessionId] = false;
        runtime.updateLocalSessionContext(activeSessionId, {
          awaitingUserMessage: false,
          hiddenUntilUserMessage: false,
        });
        markSessionActive(activeSessionId, {
          lastActivity: Date.now(),
          isStreaming: false,
          awaitingUserMessage: false,
        });
        updateAwaitingUserMessageState(activeSessionId);
      }
      const awaitingUserMessage = activeSessionId
        ? !isKnownEndedSession &&
          (awaitingUserMessageRef.current[activeSessionId] ||
            hiddenUntilUserMessageRef.current[activeSessionId])
        : false;
      if (awaitingUserMessage && !attachments?.length) {
        if ((isPublicRemoteContext || mobileNativeRuntimeBridge()) && activeSessionId) {
          console.warn(
            '[ChatDialogController] Clearing stale awaiting-user state for public remote send',
            { sessionId: activeSessionId }
          );
          awaitingUserMessageRef.current[activeSessionId] = false;
          hiddenUntilUserMessageRef.current[activeSessionId] = false;
          runtime.updateLocalSessionContext(activeSessionId, {
            awaitingUserMessage: false,
            hiddenUntilUserMessage: false,
          });
          updateAwaitingUserMessageState(activeSessionId);
        } else {
          const delivered = await queueMessageToSession(trimmed, {
            sessionId: activeSessionId,
            employeeId: currentSession?.employeeId ?? employeeId ?? resolvedAgent?.id ?? null,
            clientMessageId: requestedClientMessageId,
            onDeliveryFailure: reportDeliveryFailure,
          });
          if (!delivered) reportDeliveryFailure();
          return;
        }
      }

      const pendingApproval = completedSessionSendGates.pendingApproval
        ? pendingToolApproval
        : null;
      if (pendingApproval && !attachments?.length) {
        if ((isPublicRemoteContext || mobileNativeRuntimeBridge()) && activeSessionId) {
          console.warn(
            '[ChatDialogController] Clearing stale pending-approval gate for public remote send',
            { sessionId: activeSessionId, approvalId: pendingApproval.id }
          );
          markSessionActive(activeSessionId, { lastActivity: Date.now(), isStreaming: false });
        } else {
          const delivered = await queueMessageToSession(trimmed, {
            sessionId: activeSessionId,
            employeeId: currentSession?.employeeId ?? employeeId ?? resolvedAgent?.id ?? null,
            clientMessageId: requestedClientMessageId,
            noSessionMessage: 'Start a session before sending another message.',
            onDeliveryFailure: reportDeliveryFailure,
          });
          if (!delivered) reportDeliveryFailure();
          return;
        }
      }

      const streamingLastActivity =
        storeActiveSession?.streamingUpdatedAt ?? storeActiveSession?.lastActivity ?? 0;
      const isStreamingStale =
        streamingLastActivity > 0 && Date.now() - streamingLastActivity > 15000;
      const hasStreamingOutput =
        typeof storeActiveSession?.streamingOutput === 'string' &&
        storeActiveSession.streamingOutput.length > 0;
      let isSessionStreaming = completedSessionSendGates.sessionStreaming;
      if (
        isSessionStreaming &&
        storeActiveSession?.isStreaming &&
        !storeActiveSession?.hasPendingApproval &&
        isStreamingStale &&
        !streamingOutput &&
        !streamingBufferRef.current &&
        !liveStreamsRunning &&
        !hasStreamingOutput
      ) {
        console.warn('[ChatDialogController] Clearing stale streaming state', {
          sessionId: activeSessionId,
          streamingUpdatedAt: storeActiveSession.streamingUpdatedAt,
          lastActivity: storeActiveSession.lastActivity,
        });
        if (activeSessionId) {
          markSessionActive(activeSessionId, { lastActivity: Date.now(), isStreaming: false });
        }
        isSessionStreaming = false;
      }
      if (isSessionStreaming && !attachments?.length) {
        if (isConnectionDegraded || isPublicRemoteContext) {
          if (activeSessionId) {
            markSessionActive(activeSessionId, { lastActivity: Date.now(), isStreaming: false });
          }
        } else {
          const delivered = await queueMessageToSession(trimmed, {
            sessionId: activeSessionId,
            employeeId: currentSession?.employeeId ?? employeeId ?? resolvedAgent?.id ?? null,
            clientMessageId: requestedClientMessageId,
            noSessionMessage: 'Start a session before sending another message.',
            onDeliveryFailure: reportDeliveryFailure,
          });
          if (!delivered) reportDeliveryFailure();
          return;
        }
      }

      const normalizedSessionProvider = normalizeProviderInput(
        currentSession?.sessionContext?.providerSettings?.chatProvider ?? undefined
      );
      const invocationProvider: Provider | undefined = normalizedSessionProvider ??
        normalizeProviderInput(draftModel?.chatProvider) ??
        normalizeProviderInput(resolvedApiAgent?.providerSettings?.chatProvider) ?? undefined;

      sessionEndedRef.current = false;
      // The owning runtime accepts and persists attachment follow-ups before
      // reconnecting to its existing provider. Text-only UI queues cannot carry files.
      if (isSendingRef.current && !attachments?.length) {
        const queuedSessionId = sessionId || currentSession?.id;
        const delivered = await queueMessageToSession(trimmed, {
          sessionId: queuedSessionId,
          employeeId: currentSession?.employeeId ?? employeeId ?? resolvedAgent?.id ?? null,
          clientMessageId: requestedClientMessageId,
          noSessionMessage: 'Start a session before sending another message.',
          onDeliveryFailure: reportDeliveryFailure,
        });
        if (!delivered) reportDeliveryFailure();
        return;
      }
      isSendingRef.current = true;

      const messageWithSystemPrompt = trimmed;
      const shouldRecordUser = recordUserMessage !== false;
      activateStopLatch();
      setLoading(true);
      setSlowTextFillerPending(true);
      setSlowTextFillerText('');
      setErrorBanner(null);
      setLocallyAborted(false);

      let existingSessionId =
        normalizeSessionId(sessionId) ??
        normalizeSessionId(sessionIdRef.current) ??
        normalizeSessionId(currentSession?.id) ??
        normalizeSessionId(initialSession?.id) ??
        null;

      if (existingSessionId && useSessionStreamingStore.getState().endedSessions[existingSessionId]) {
        const existingConversation = useSessionConversationStore
          .getState()
          .getConversation(existingSessionId, conversationScope);
        const hasConversationContext =
          Boolean(existingConversation) ||
          currentSession?.id === existingSessionId ||
          initialSession?.id === existingSessionId;

        if (!hasConversationContext) {
          existingSessionId = null;
        } else if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(() => [
            '[ChatDialogController] Reusing ended session with loaded context',
            { existingSessionId },
          ]);
        }
      }

      if (forkedFromSessionId && existingSessionId === forkedFromSessionId) {
        existingSessionId = null;
      }
      let resolvedSessionId: string | null = existingSessionId;
      let sourceSession =
        currentSession?.id && currentSession.id === existingSessionId ? currentSession : null;

      if (!resolvedSessionId) {
        try {
          const initialModel = draftModel?.chatModel ?? effectiveModel;
          const draftOptions = {
            ...(draftWorkingDirectory ? { workingDirectory: draftWorkingDirectory } : {}),
            ...(normalizedSessionContext ? { context: normalizedSessionContext } : {}),
          };
          const isRemoteChat = !!sessionApiConfig?.buildInitSessionPath;
          let init: any;
          const initStart = performance.now();
          if (isPrivateNativeRuntimeView()) {
            init = await runtimeAPI.initSession({
              employeeId,
              ...(invocationProvider ? { provider: invocationProvider } : {}),
              ...(initialModel ? { model: initialModel } : {}),
              ...draftOptions,
              userInitiated: true,
              focus: false,
            });
          } else if (isRemoteChat) {
            const initPath = sessionApiConfig?.buildInitSessionPath?.(employeeId, invocationProvider);
            if (!initPath) {
              throw new Error('Unable to create session');
            }
            const path = deviceId
              ? `${initPath}${initPath.includes('?') ? '&' : '?'}deviceId=${encodeURIComponent(deviceId)}`
              : initPath;
            const generation = ++pendingInit.current;
            const beforeInit = sessionIdRef.current;
            const assertCurrent = runtimeAPI.captureSecurityScope();
            const preferences = await getUserNotificationPreferences();
            assertCurrent();
            const create = (clientRequestId?: string) => typedApi.call({
              method: 'POST',
              path,
              body: {
                employeeId,
                ...(invocationProvider ? { provider: invocationProvider } : {}),
                ...(initialModel ? { model: initialModel } : {}),
                ...draftOptions,
                userInitiated: true,
                remotelyInitiated: true,
                remoteAuth: { emailNotificationsEnabled: preferences.emailNotifications },
                ...(clientRequestId ? { clientRequestId } : {}),
              },
            });
            // Only replay against the same explicitly selected computer.
            init = deviceId && employeeId && initPath === '/chats/init'
              ? await createRemoteChatWithReplay(create, () =>
                  pendingInit.current === generation && isSendingRef.current && sessionIdRef.current === beforeInit)
              : await create();
          } else {
            init = await typedApi.post(
              '/sessions/init',
              { employeeId, ...draftOptions, userInitiated: true }
            );
          }
          console.log(
            `⏱️ [FE:TIMING] Session init API: ${(performance.now() - initStart).toFixed(0)}ms`
          );

          if (!(init?.success && typeof init.sessionId === 'string' && init.sessionId.trim())) {
            throw new Error('Unable to create session');
          }

          const initializedSessionId = init.sessionId.trim();
          if (draftModel) {
            await saveChatModelSelection(employeeId, deviceId, initializedSessionId, draftModel);
          }
          resolvedSessionId = initializedSessionId;
          const sessionProvider =
            (init.provider ? normalizeProviderInput(init.provider) : null) ?? invocationProvider;
          const sessionModel = init.model ?? effectiveModel ?? undefined;

          analyticsService.trackSession('session_start', {
            provider: sessionProvider ?? undefined,
            model: sessionModel ?? undefined,
            employeeId: employeeId ?? undefined,
            sessionId: initializedSessionId,
          });
          analyticsService.trackEvent('chat_created', {
            employee_id: employeeId,
            session_id: resolvedSessionId,
            provider_name: sessionProvider ?? undefined,
            model_name: sessionModel ?? undefined,
            source: isRemoteChat ? 'remote_chat' : 'desktop_chat',
          });

          sourceSession = {
            id: resolvedSessionId,
            employeeId,
            agentName: resolvedAgent?.name ?? employeeId,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: '',
            messages: [],
            toolExecutions: [],
            sessionContext: {
              ...(deviceId ? { deviceId } : {}),
              providerSettings: {
                chatProvider: sessionProvider,
                chatModel: sessionModel,
                ...draftModel,
              },
            },
            pausedAction: null,
          };
          sessionIdRef.current = resolvedSessionId;
          setSessionId(resolvedSessionId);

          if (
            typeof employeeId === 'string' &&
            employeeId.trim().length > 0 &&
            !sessionEventsManager.isSubscribed(initializedSessionId)
          ) {
            sessionEventsManager.subscribeToSession(initializedSessionId, employeeId).catch(error => {
              console.warn('[handleStream] Failed to subscribe to new session events', {
                sessionId: initializedSessionId,
                employeeId,
                error,
              });
            });
          }

          markSessionActive(resolvedSessionId, {
            employeeId,
            agentName: resolvedAgent?.name ?? employeeId,
            title: messageWithSystemPrompt || resolvedAgent?.name || employeeId,
            provider: sessionProvider,
            lastActivity: Date.now(),
            isStreaming: true,
            prewarm: init?.prewarmed === true,
          });

          hydratedSessionsRef.current.add(resolvedSessionId);
          if (forkedFromSessionId && forkedFromSessionId !== resolvedSessionId) {
            clearLiveStream(forkedFromSessionId);
          }
          setForkedFromSessionId(null);
          forkHydratedRef.current = false;
        } catch (error) {
          console.error('❌ Failed to initialise session', error);
          setLoading(false);
          isSendingRef.current = false;
          // A team Viewer's send from a chat they can read is refused here when it has to
          // start a session first (POST /chats/init). The answer is the fixed 403 wording,
          // which blames the connection; a readable chat means sign-in works, so name the role.
          const refusal = classifySendRefusal(error);
          const readableSessionId = activeSessionId ?? forkedFromSessionId ?? null;
          if (refusal.byRole && readableSessionId) {
            console.warn('[ChatDialogController] The computer refused a chat message', {
              status: refusal.status,
              code: refusal.code,
              sessionId: readableSessionId,
              employeeId: employeeId ?? null,
              deviceId: invocationDeviceId ?? deviceId ?? null,
            });
            reportDeliveryFailure({ reason: SEND_REFUSED_BY_ROLE_REASON, sessionId: readableSessionId });
            return;
          }
          reportDeliveryFailure({
            sessionId: readableSessionId ?? (employeeId ? `pending-session-${employeeId}` : null),
            reason: error instanceof Error && error.message ? error.message : 'The chat could not be started.',
          });
          return;
        }
      }

      if (!resolvedSessionId) {
        setLoading(false);
        isSendingRef.current = false;
        reportDeliveryFailure({ reason: 'The chat could not be started.' });
        return;
      }

      const storedConversation = useSessionConversationStore
        .getState()
        .getConversation(resolvedSessionId, conversationScope);
      if (!sourceSession && storedConversation) {
        sourceSession = storedConversation;
      }
      const sessionContextEmployeeId = sessionContextRef.current[resolvedSessionId]?.employeeId ?? null;
      const streamingSession =
        useSessionStreamingStore.getState().activeSessions[resolvedSessionId];
      const normalizedInvocationEmployeeId = resolveInvocationEmployeeId(
        sourceSession?.employeeId,
        storedConversation?.employeeId,
        sessionContextEmployeeId,
        currentSession?.id === resolvedSessionId ? currentSession.employeeId : null,
        initialSession?.id === resolvedSessionId ? initialSession.employeeId : null,
        streamingSession?.employeeId,
        resolvedAgent?.id,
        employeeId
      );
      if (!normalizedInvocationEmployeeId) {
        setLoading(false);
        isSendingRef.current = false;
        reportDeliveryFailure({
          reason: 'The employee for this chat could not be resolved.',
          sessionId: resolvedSessionId,
        });
        return;
      }
      const normalizedInvocationAgentName =
        resolveInvocationEmployeeId(
          sourceSession?.agentName,
          storedConversation?.agentName,
          sessionContextRef.current[resolvedSessionId]?.agentName,
          currentSession?.agentName,
          initialSession?.agentName,
          resolvedAgent?.name,
          streamingSession?.agentName
        ) ?? normalizedInvocationEmployeeId;
      const subscriptionEmployeeId = normalizedInvocationEmployeeId;
      if (
        subscriptionEmployeeId &&
        typeof subscriptionEmployeeId === 'string' &&
        subscriptionEmployeeId.trim().length > 0 &&
        !sessionEventsManager.isSubscribed(resolvedSessionId)
      ) {
        sessionEventsManager
          .subscribeToSession(resolvedSessionId, subscriptionEmployeeId)
          .catch(error => {
            console.warn('[handleStream] Failed to subscribe before provider send', {
              sessionId: resolvedSessionId,
              employeeId: subscriptionEmployeeId,
              error,
            });
          });
      }

      promoteSketchAttachmentStreams({
        attachments,
        targetSessionId: resolvedSessionId,
        targetEmployeeId: normalizedInvocationEmployeeId,
        sourceSessionId: existingSessionId,
      });

      clearLocalStoppedSession(resolvedSessionId);
      const localDispatchAt = Date.now();
      markSessionActive(resolvedSessionId, {
        employeeId: normalizedInvocationEmployeeId,
        agentName: normalizedInvocationAgentName,
        lastActivity: localDispatchAt,
        isStreaming: true,
        prewarm: false,
      });

      if (awaitingUserMessageRef.current[resolvedSessionId]) {
        awaitingUserMessageRef.current[resolvedSessionId] = false;
        updateAwaitingUserMessageState(resolvedSessionId);
      }

      const controller = new AbortController();
      activeStreamControllerRef.current = controller;

      const uiAttachments =
        attachments && attachments.length > 0
          ? attachments.map(attachment => ({
              name: attachment.name,
              mimeType: attachment.mimeType,
              size: attachment.size,
              sessionAssetUri: attachment.sessionAssetUri,
              relativePath: attachment.relativePath,
              localUri: attachment.localUri,
              ...(attachment.appId ? { appId: attachment.appId } : {}),
              ...(attachment.appName ? { appName: attachment.appName } : {}),
              ...(attachment.windowId ? { windowId: attachment.windowId } : {}),
              ...(attachment.tabId ? { tabId: attachment.tabId } : {}),
              ...(attachment.tabName ? { tabName: attachment.tabName } : {}),
              ...(attachment.windowName ? { windowName: attachment.windowName } : {}),
              ...(attachment.appIcon ? { appIcon: attachment.appIcon } : {}),
            }))
          : null;
      const userMessageRecord = shouldRecordUser
        ? buildRecordedUserMessage(trimmed, uiAttachments, requestedClientMessageId)
        : null;
      const normalizedClientMessageId = resolveTurnId(requestedClientMessageId, userMessageRecord);

      const baseMessages = sourceSession?.messages ?? [];
      const nextMessages = userMessageRecord ? [...baseMessages, userMessageRecord] : baseMessages;

      const fallbackTitle = trimmed.substring(0, 60);
      const hasExistingTitle = Boolean(
        typeof sourceSession?.title === 'string' && sourceSession.title.trim().length > 0
      );
      const baseSession: SessionConversation = sourceSession
        ? {
            ...sourceSession,
            messages: nextMessages,
            lastActivity: new Date(),
            title: shouldRecordUser && !hasExistingTitle ? fallbackTitle : sourceSession.title,
          }
        : {
            id: resolvedSessionId,
            employeeId: normalizedInvocationEmployeeId,
            agentName: normalizedInvocationAgentName,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: shouldRecordUser ? fallbackTitle : fallbackTitle || 'Session',
            messages: nextMessages,
            toolExecutions: [],
            pausedAction: null,
            sessionContext: {
              ...(deviceId ? { deviceId } : {}),
              providerSettings: {
                chatProvider: invocationProvider,
                chatModel: effectiveModel ?? undefined,
              },
            },
          };

      if (userMessageRecord) {
        const existingPending = pendingClientMessagesRef.current[resolvedSessionId] ?? [];
        pendingClientMessagesRef.current[resolvedSessionId] = [
          ...existingPending,
          userMessageRecord,
        ];
      }

      if (shouldRecordUser || !currentSession) {
        initializeSessionFromConversation(baseSession);
      }
      updateStreamingOutput(() => '');

      let receivedStreamEvent = false;
      let receivedProviderError = false;

      const handleError = (error: unknown) => {
        const domExceptionCtor: typeof DOMException | undefined =
          typeof DOMException !== 'undefined' ? DOMException : undefined;
        const isAbortError =
          (domExceptionCtor && error instanceof domExceptionCtor && error.name === 'AbortError') ||
          (error instanceof Error && error.name === 'AbortError');

        if (isAbortError) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog('ℹ️ [ChatDialogController] Stream cancelled by user');
          }
          updateStreamingOutput(() => '');
          clearStopLatch();
          setErrorBanner(null);
          return;
        }

        if (isScopedRemoteContext && runtimeAPI.isTransientRemoteTunnelError(error)) {
          console.warn(
            '[ChatDialogController] Stream interrupted by transient remote tunnel error; reconnecting silently',
            {
              sessionId: resolvedSessionId,
              error,
            }
          );
          setErrorBanner(null);
          updateStreamingOutput(() => '');
          if (resolvedSessionId) {
            markSessionActive(resolvedSessionId, {
              isStreaming: false,
              lastActivity: Date.now(),
            });
          }
          clearStopLatch();
          return;
        }

        console.error('❌ Stream error', error);
        const message =
          error instanceof Error ? error.message : 'Agent reported an error while processing.';
        setErrorBanner(message);
        receivedProviderError = true;
        receivedStreamEvent = true;
        processStreamEvent(
          { type: 'error', error: message, timestamp: new Date().toISOString() },
          { sessionId: resolvedSessionId! }
        );
        updateStreamingOutput(() => '');
        clearStopLatch();
      };

      const processEventWrapper = (event: any) => {
        if (controller.signal.aborted) {
          return;
        }

        try {
          const firstEvent = !receivedStreamEvent;
          receivedStreamEvent = true;
          if (['error', 'provider_error', 'providerError', 'provider_quota_exceeded'].includes(event?.type)) {
            receivedProviderError = true;
          }
          if (firstEvent && !receivedProviderError && !suppressUserMessageLog) onTurnStarted?.(resolvedSessionId);
          const signature = serializeEvent(event);
          if (signature) {
            const buffer =
              liveProcessedEventBufferRef.current[resolvedSessionId!] ?? new Set<string>();
            buffer.add(signature);
            while (buffer.size > 500) {
              const iterator = buffer.values();
              const first = iterator.next();
              if (first.done || !first.value) {
                break;
              }
              buffer.delete(first.value);
            }
            liveProcessedEventBufferRef.current[resolvedSessionId!] = buffer;
          }
          processStreamEvent(event, { sessionId: resolvedSessionId! });
        } catch (error) {
          handleError(error);
        }
      };

      const invokeProvider = async () => {
        const shouldEnableDesktopStream =
          effectiveStreamPreferences.app || effectiveStreamPreferences.desktop;
        let firstEventReceived = false;
        let firstEventTimeoutId: number | null = null;
        let earlyReconcileTimeoutId: number | null = null;
        const streamStartTime = performance.now();
        console.log(
          `⏱️ [FE:TIMING] Pre-stream setup: ${(streamStartTime - feTimingStart).toFixed(0)}ms`
        );

        earlyReconcileTimeoutId = window.setTimeout(() => {
          if (firstEventReceived || controller.signal.aborted || !resolvedSessionId) {
            return;
          }
          void hydrateSession(resolvedSessionId, { force: true });
          const reconnectEmployeeId = subscriptionEmployeeId;
          if (reconnectEmployeeId) {
            void sessionEventsManager
              .forceReconnect(resolvedSessionId, reconnectEmployeeId)
              .catch(error => {
                console.warn(
                  '[ChatDialogController] Failed early reconnect during session reconcile',
                  {
                    sessionId: resolvedSessionId,
                    reconnectEmployeeId,
                    error,
                  }
                );
              });
          }
        }, 4000);

        firstEventTimeoutId = window.setTimeout(() => {
          if (firstEventReceived || controller.signal.aborted) {
            return;
          }
          if (resolvedSessionId) {
            void hydrateSession(resolvedSessionId, { force: true });
          }
          // A quiet provider may still be preparing or reasoning. Reconnect the
          // observer without cancelling the admitted native invocation. Desktop
          // maps controller.abort() to killing the provider process.
          if (resolvedSessionId && subscriptionEmployeeId) {
            void sessionEventsManager
              .forceReconnect(resolvedSessionId, subscriptionEmployeeId)
              .catch(error => {
                console.warn('[ChatDialogController] Failed first-event session reconnect', {
                  sessionId: resolvedSessionId,
                  reconnectEmployeeId: subscriptionEmployeeId,
                  error,
                });
              });
          }
        }, 15000);

        try {
          await streamSessionProviderInvocation(
            {
              deviceId: invocationDeviceId,
              employeeId: normalizedInvocationEmployeeId,
              body: {
                query: messageWithSystemPrompt,
                ...(attachments && attachments.length > 0
                  ? {
                      attachments: attachments.map(attachment => ({
                        name: attachment.name,
                        mimeType: attachment.mimeType,
                        size: attachment.size,
                        base64: attachment.base64,
                        ...(attachment.appId ? { appId: attachment.appId } : {}),
                        ...(attachment.appName ? { appName: attachment.appName } : {}),
                        ...(attachment.windowId ? { windowId: attachment.windowId } : {}),
                        ...(attachment.tabId ? { tabId: attachment.tabId } : {}),
                        ...(attachment.tabName ? { tabName: attachment.tabName } : {}),
                        ...(attachment.windowName ? { windowName: attachment.windowName } : {}),
                        ...(attachment.appIcon ? { appIcon: attachment.appIcon } : {}),
                      })),
                    }
                  : {}),
                sessionId: resolvedSessionId ?? undefined,
                ...(normalizedClientMessageId ? { queuedMessageId: normalizedClientMessageId } : {}),
                ...(!(mobileNativeRuntimeBridge() || isPrivateNativeRuntimeView()) ? {
                  suppressUserMessageLog,
                  enableBrowserStream: effectiveStreamPreferences.browser,
                  enableDesktopStream: shouldEnableDesktopStream,
                  enableBrowserStreaming: effectiveStreamPreferences.browser,
                  enableDesktopStreaming: shouldEnableDesktopStream,
                } : {}),
                ...(voiceMode ? { voiceMode: true } : {}),
              },
              signal: controller.signal,
              onStart: streamId => {
                activeStreamIdRef.current = streamId;
              },
              onEvent: event => {
                if (!firstEventReceived) {
                  firstEventReceived = true;
                  setLoading(false);
                  if (firstEventTimeoutId !== null) {
                    clearTimeout(firstEventTimeoutId);
                    firstEventTimeoutId = null;
                  }
                  if (earlyReconcileTimeoutId !== null) {
                    clearTimeout(earlyReconcileTimeoutId);
                    earlyReconcileTimeoutId = null;
                  }
                }
                processEventWrapper(event);
              },
            },
            storedConversation,
            currentSession?.id === resolvedSessionId ? currentSession : null,
            isPublicRemoteContext
          );
        } finally {
          if (earlyReconcileTimeoutId !== null) {
            clearTimeout(earlyReconcileTimeoutId);
          }
          if (firstEventTimeoutId !== null) {
            clearTimeout(firstEventTimeoutId);
          }
        }
      };

      try {
        const maxRetries = 1;
        const retryDelayMs = 10000;
        // Only an existing session with a recorded message ID is deduplicated by the device.
        const canReattach = Boolean(resolvedSessionId && normalizedClientMessageId && !suppressUserMessageLog);
        let reattachAttempt = 0;

        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
          try {
            await invokeProvider();
            if (!receivedProviderError) {
              if (!receivedStreamEvent && !suppressUserMessageLog && !controller.signal.aborted) onTurnStarted?.(resolvedSessionId);
              await hydrateSession(resolvedSessionId, { force: true });
            }
            if (resolvedSessionId) {
              const hydratedConversation = useSessionConversationStore
                .getState()
                .getConversation(resolvedSessionId, conversationScope);
              const hydratedContext = hydratedConversation?.sessionContext as
                | (SessionConversation['sessionContext'] & {
                    respondedAt?: unknown;
                  })
                | undefined;
              const hasFinalizedSessionContext = Boolean(
                hydratedContext?.awaitingUserMessage === true || hydratedContext?.respondedAt
              );
              if (hasFinalizedSessionContext) {
                awaitingUserMessageRef.current[resolvedSessionId] = true;
                hiddenUntilUserMessageRef.current[resolvedSessionId] = false;
                updateAwaitingUserMessageState(resolvedSessionId);
                markSessionActive(resolvedSessionId, {
                  lastActivity: Date.now(),
                  isStreaming: false,
                  hasPendingApproval: false,
                  pausedAction: null,
                });
                clearStopLatch();
                setLoading(false);
                setSlowTextFillerPending(false);
                setSlowTextFillerText('');
                updateStreamingOutput(() => '');
                streamingBufferRef.current = '';
              }
            }
            break;
          } catch (error) {
            const domExceptionCtor: typeof DOMException | undefined =
              typeof DOMException !== 'undefined' ? DOMException : undefined;
            const isAbortError =
              (domExceptionCtor &&
                error instanceof domExceptionCtor &&
                error.name === 'AbortError') ||
              (error instanceof Error && error.name === 'AbortError');

            if (isAbortError) {
              handleError(error);
              break;
            }

            if (canReattach && reattachAttempt < SEND_REATTACH_DELAYS_MS.length &&
                isTransientSendFailure(error)) {
              await waitUnlessAborted(SEND_REATTACH_DELAYS_MS[reattachAttempt++], controller.signal);
              if (controller.signal.aborted) return;
              attempt -= 1; // A reattach does not use the ordinary retry.
              continue;
            }

            // A tunneled response can fail after the owning runtime accepted this
            // exact message. Confirm durable delivery before restoring or retrying it.
            if (!receivedStreamEvent && resolvedSessionId && normalizedInvocationEmployeeId &&
                userMessageRecord?.clientMessageId) {
              let delivered = false;
              try {
                const receipt = await runtimeAPI.instance.getChat(
                  resolvedSessionId,
                  normalizedInvocationEmployeeId,
                  { includeMessages: true, includeToolExecutions: false, messageLimit: 256 },
                  invocationDeviceId,
                  { fresh: true }
                );
                const conversation = resolveRuntimeChatConversation(receipt);
                const receiptDeviceId = conversation
                  ? resolveSessionActionDeviceId(conversation, null, null) : null;
                delivered = receipt.success !== false &&
                  conversation?.id === resolvedSessionId &&
                  conversation.employeeId === normalizedInvocationEmployeeId &&
                  (!invocationDeviceId || !receiptDeviceId || receiptDeviceId === invocationDeviceId) &&
                  Boolean(conversation.messages?.some(message => message.role === 'user' &&
                    (message.clientMessageId === userMessageRecord.clientMessageId ||
                      message.metadata?.clientMessageId === userMessageRecord.clientMessageId)));
              } catch (receiptError) {
                console.warn('[ChatDialogController] Could not reconcile send delivery', receiptError);
              }
              if (delivered) {
                if (controller.signal.aborted) return;
                onTurnStarted?.(resolvedSessionId);
                if (isTransientSendFailure(error) || runtimeAPI.isTransientRemoteTunnelError(error)) {
                  // The device saved this turn. Leave the no-event flag intact so the
                  // remote finally path refreshes history and reconnects the stream.
                  clearStopLatch();
                  updateStreamingOutput(() => '');
                  setErrorBanner(null);
                  if (!isScopedRemoteContext) {
                    void hydrateSession(resolvedSessionId, { force: true });
                  }
                } else {
                  handleError(error);
                }
                break;
              }
            }

            // A phone that could not encrypt the file in time sent nothing. Hand it back now
            // instead of encrypting the whole file again.
            // A plain 403 on a chat this person can read is a role refusal whichever error
            // class the transport used for it.
            const refusal = classifySendRefusal(error);
            const refusedByRole = !receivedStreamEvent && refusal.byRole &&
              !runtimeAPI.isTransientRemoteTunnelError(error);
            const explicitlyRejected =
              (error as { code?: unknown } | null)?.code === 'native_encryption_timeout' ||
              (error instanceof ProviderInvocationHttpError &&
                [400, 401, 403, 404, 405, 413, 415, 422].includes(error.status)) ||
              refusedByRole;
            if (explicitlyRejected && !receivedStreamEvent && userMessageRecord?.clientMessageId) {
              const rejectedId = userMessageRecord.clientMessageId;
              removeMessageFromSessionEvents(resolvedSessionId, rejectedId);
              pendingClientMessagesRef.current[resolvedSessionId] = (
                pendingClientMessagesRef.current[resolvedSessionId] ?? []
              ).filter((message: SessionMessage) => message.clientMessageId !== rejectedId);
              const conversationStore = useSessionConversationStore.getState();
              conversationStore.removeMessageByClientId(resolvedSessionId, rejectedId);
              // A remote reader keeps the chat only under its device and employee key.
              if (invocationDeviceId) {
                conversationStore.removeMessageByClientId(
                  scopedConversationKey(resolvedSessionId, {
                    deviceId: invocationDeviceId,
                    employeeId: normalizedInvocationEmployeeId,
                  }),
                  rejectedId
                );
              }
              setCurrentSession((previous: SessionConversation | null) =>
                previous?.id === resolvedSessionId
                  ? {
                      ...previous,
                      messages: (previous.messages ?? []).filter(
                        message => message.clientMessageId !== rejectedId
                      ),
                    }
                  : previous
              );
              console.warn('[ChatDialogController] The computer refused a chat message', {
                status: refusal.status,
                code: refusal.code ?? (error as { code?: unknown } | null)?.code ?? null,
                sessionId: resolvedSessionId,
                employeeId: normalizedInvocationEmployeeId,
                deviceId: invocationDeviceId ?? null,
              });
              reportDeliveryFailure({
                // A remote refusal carries only its status line ("REST API error: 403 Forbidden")
                // or the fixed 403 code. A chat that can be read but not written is a role limit.
                reason: refusal.byRole
                  ? SEND_REFUSED_BY_ROLE_REASON
                  : error instanceof Error && error.message ? error.message
                  : 'The computer rejected the message.',
                sessionId: resolvedSessionId,
                employeeId: normalizedInvocationEmployeeId,
              });
            }
            // The fallback retry needs the same device deduplication guarantee as reattachment.
            const hasRetryRemaining = canReattach && !explicitlyRejected && attempt < maxRetries;
            if (!hasRetryRemaining) {
              if (!receivedStreamEvent) {
                reportDeliveryFailure({
                  unconfirmed: !explicitlyRejected,
                  reason: !explicitlyRejected ? DELIVERY_UNCONFIRMED
                    : refusedByRole ? SEND_REFUSED_BY_ROLE_REASON
                    : error instanceof Error && error.message ? error.message : 'The computer did not answer.',
                  sessionId: resolvedSessionId,
                  employeeId: normalizedInvocationEmployeeId,
                });
              }
              if (refusedByRole) {
                // The model never ran, so this is not a provider error. Sending it through
                // handleError would raise the provider account dialog for the "403" in its text.
                setSlowTextFillerPending(false);
                setSlowTextFillerText('');
                updateStreamingOutput(() => '');
                clearStopLatch();
                setLoading(false);
                markSessionActive(resolvedSessionId, { isStreaming: false, lastActivity: Date.now() });
                break;
              }
              handleError(error);
              break;
            }

            if (resolvedSessionId) {
              retryBackoffSessionsRef.current.add(resolvedSessionId);
              markSessionActive(resolvedSessionId, {
                isStreaming: false,
                lastActivity: Date.now(),
              });
            }

            try {
              await new Promise(resolve => setTimeout(resolve, retryDelayMs));
            } finally {
              if (resolvedSessionId) {
                retryBackoffSessionsRef.current.delete(resolvedSessionId);
              }
            }

            if (controller.signal.aborted) {
              return;
            }

            if (resolvedSessionId) {
              markSessionActive(resolvedSessionId, {
                isStreaming: false,
                lastActivity: Date.now(),
              });
            }
          }
        }
      } finally {
        if (resolvedSessionId) {
          retryBackoffSessionsRef.current.delete(resolvedSessionId);
        }
        if (activeStreamControllerRef.current === controller) {
          activeStreamControllerRef.current = null;
        }
        isSendingRef.current = false;
        const didReceiveEvents = receivedStreamEvent;
        const capturedSessionId = resolvedSessionId;
        setTimeout(() => {
          setLoading(false);
          if (!didReceiveEvents && capturedSessionId && isScopedRemoteContext) {
            void hydrateSession(capturedSessionId, { force: true });
            if (subscriptionEmployeeId) {
              void sessionEventsManager
                .forceReconnect(capturedSessionId, subscriptionEmployeeId)
                .catch(error => {
                  console.warn('[ChatDialogController] Failed final remote session reconnect', {
                    sessionId: capturedSessionId,
                    reconnectEmployeeId: subscriptionEmployeeId,
                    error,
                  });
                });
            }
            return;
          }
          if (!didReceiveEvents && capturedSessionId) {
            markSessionActive(capturedSessionId, {
              isStreaming: false,
              lastActivity: Date.now(),
            });
          }
        }, 2000);
      }
    },
    [
      resolvedAgent?.name,
      employeeId,
      currentSession,
      hydrateSession,
      processStreamEvent,
      sessionId,
      forkedFromSessionId,
      initialSession?.id,
      initialSession?.employeeId,
      initialSession?.agentName,
      normalizeSessionId,
      showError,
      queueMessageToSession,
      isConnectionDegraded,
      effectiveStreamPreferences.browser,
      effectiveStreamPreferences.app,
      effectiveStreamPreferences.desktop,
      effectiveStreamPreferences.terminal,
      sessionApiConfig,
      draftWorkingDirectory,
      draftModel,
      onTurnStarted,
      clearLiveStream,
      clearStopLatch,
      initializeSessionFromConversation,
      effectiveModel,
      resolvedApiAgent,
      markSessionActive,
      updateAwaitingUserMessageState,
      providerQuotaDialog,
      providerQuotaDialogOpen,
      promoteSketchAttachmentStreams,
      setMessage,
      setCurrentSession,
      removeMessageFromSessionEvents,
      deviceId,
      conversationScope,
    ]
  );

  return { handleStream };
};
