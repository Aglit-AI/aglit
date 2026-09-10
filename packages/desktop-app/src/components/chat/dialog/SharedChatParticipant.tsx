import { useCallback, useEffect, useRef, useState } from 'react';
import type { RuntimeApi, SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import {
  buildConversationFromEvents, conversationToEvents, type SessionEvent,
} from './chatDialogStateHelpers';
import { useToolTimelineEvents } from './useToolTimelineEvents';
import { useMessageStreamEvents } from './useMessageStreamEvents';
import { useLiveStreamEnvelopeEvents } from './useLiveStreamEnvelopeEvents';
import { scopeSharedChatAssets } from './sharedChatConversation';
import type { SharedChatConversation } from './sharedChatConversation';
import { dedupeTimelineTools } from '../timelineModel';

/** A normal session observer, without another composer, viewer, or agent invocation. */
export function SharedChatParticipant({ participant, workspaceId, onChange }: {
  participant: RuntimeApi.ChatDesktopParticipant;
  workspaceId: string;
  onChange: (snapshot: SharedChatConversation) => void;
}) {
  const { sessionId, agentId, deviceId } = participant;
  const conversationRef = useRef<SessionConversation | null>(null);
  const participantRef = useRef(participant);
  participantRef.current = participant;
  const sessionEventsRef = useRef<Record<string, SessionEvent[]>>({});
  const hiddenUntilUserMessageRef = useRef<Record<string, boolean>>({});
  const streamingBufferRef = useRef('');
  const streamingThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syntheticFillerTextRef = useRef<string | null>(null);
  const lastLiveEventSignatureRef = useRef<Record<string, { signature: string; timestamp: number }>>({});
  const [streamingOutput, setStreamingOutput] = useState('');
  const streamingStartedAtRef = useRef<Date | null>(null);
  const publish = useCallback(() => {
    const conversation = conversationRef.current;
    if (!conversation) return;
    const text = streamingBufferRef.current;
    if (text && !streamingStartedAtRef.current) streamingStartedAtRef.current = new Date();
    if (!text) streamingStartedAtRef.current = null;
    onChange({ participant: participantRef.current, workspaceId, conversation: text ? {
      ...conversation, messages: [...conversation.messages, {
        id: `streaming:${sessionId}`, role: 'assistant', content: text,
        timestamp: streamingStartedAtRef.current!, messageType: 'thought',
      }],
    } : conversation });
  }, [onChange, workspaceId, sessionId]);
  const rebuildConversationFromEvents = useCallback(() => {
    const previous = conversationRef.current;
    if (!previous) return;
    conversationRef.current = {
      ...previous,
      ...buildConversationFromEvents({
        sessionId, agentId, agentName: participantRef.current.displayName,
        startTime: new Date(previous.startTime), title: previous.title, sessionPath: previous.sessionPath ?? '',
        sessionContext: previous.sessionContext,
      }, sessionEventsRef.current[sessionId] ?? []),
    };
    publish();
  }, [sessionId, agentId, publish]);
  const updateToolExecutionRecord = useCallback((
    trackedSessionId: string, id: string,
    update: (previous: ToolExecutionRecord | undefined) => ToolExecutionRecord
  ) => {
    const events = sessionEventsRef.current[trackedSessionId] ?? [];
    const index = events.findIndex(event => event.kind === 'tool_snapshot' && event.record.id === id);
    const previousEvent = events[index];
    const previous = previousEvent?.kind === 'tool_snapshot' ? previousEvent.record : undefined;
    const execution = update(previous);
    const next = { kind: 'tool_snapshot' as const, timestamp: new Date(execution.timestamp), record: execution };
    sessionEventsRef.current[trackedSessionId] = index < 0
      ? [...events, next] : events.map((event, position) => position === index ? next : event);
    rebuildConversationFromEvents();
  }, [rebuildConversationFromEvents]);
  const { handleToolTimelineEvent } = useToolTimelineEvents({ hideToolEvents: false, updateToolExecutionRecord });
  const { handleMessageStreamEvent } = useMessageStreamEvents({
    hiddenUntilUserMessageRef, sessionEventsRef, streamingBufferRef, streamingThrottleRef,
    syntheticFillerTextRef, setStreamingOutput,
    updateStreamingOutput: (update: (previous: string) => string) => {
      const next = update(streamingBufferRef.current);
      streamingBufferRef.current = next;
      setStreamingOutput(next);
    },
    clearSlowTextFillers: () => {}, isSyntheticFillerOutput: () => false,
    updateToolExecutionRecord, rebuildConversationFromEvents,
  });
  const { handleLiveStreamEnvelopeEvent } = useLiveStreamEnvelopeEvents({
    agentId, resolvedAgent: null, serializeEvent: JSON.stringify, lastLiveEventSignatureRef,
  });
  const handlersRef = useRef({ handleToolTimelineEvent, handleMessageStreamEvent, handleLiveStreamEnvelopeEvent });
  handlersRef.current = { handleToolTimelineEvent, handleMessageStreamEvent, handleLiveStreamEnvelopeEvent };

  useEffect(() => {
    let disposed = false;
    let cursor = 0;
    let inFlight = false;
    let dirty = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      if (disposed) return;
      if (inFlight) { dirty = true; return; }
      inFlight = true;
      const startCursor = sessionEventsManager.getEventCursor(sessionId);
      try {
        const result = await getRuntimeAPI().getChat(sessionId, agentId, {
          includeMessages: true, includeToolExecutions: true, includeFullToolData: false,
        }, workspaceId, deviceId);
        if (disposed) return;
        const conversation = (result.conversation ?? result.chat) as SessionConversation | undefined;
        if (!conversation) throw new Error(result.error || 'Participant chat history is unavailable');
        const previous = conversationRef.current;
        if (previous?.id === conversation.id && previous.agentId === conversation.agentId) {
          // Lightweight history omits full results. Preserve native event data just as
          // the regular timeline does, so a refresh cannot erase a completed preview.
          conversation.toolExecutions = dedupeTimelineTools([
            ...(previous.toolExecutions ?? []), ...(conversation.toolExecutions ?? []),
          ]);
        }
        handlersRef.current.handleLiveStreamEnvelopeEvent({
          type: 'live_stream_snapshot', sessionId, agentId,
          snapshots: scopeSharedChatAssets(conversation.liveStreamSnapshots ?? {}, { sessionId, agentId, deviceId, workspaceId }),
        }, sessionId);
        conversationRef.current = conversation;
        sessionEventsRef.current[sessionId] = conversationToEvents(conversation);
        const previouslyConsumedCursor = cursor;
        cursor = startCursor;
        consume(previouslyConsumedCursor);
        publish();
      } catch (error) {
        if (!disposed) console.warn('[SharedChatParticipant] Failed to reconcile participant history', { sessionId, error });
      } finally {
        inFlight = false;
        if (!disposed && dirty) { dirty = false; scheduleRefresh(); }
      }
    };
    const scheduleRefresh = () => {
      if (!disposed && timer === undefined) timer = setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 1500);
    };
    const consume = (skipEphemeralThrough = 0) => {
      if (disposed || !conversationRef.current) return;
      const events = sessionEventsManager.getSessionEvents(sessionId);
      const latest = sessionEventsManager.getEventCursor(sessionId);
      const pending = events.slice(Math.max(0, events.length - (latest - cursor)));
      cursor = latest;
      for (const [index, rawEvent] of pending.entries()) {
        if (typeof rawEvent.type !== 'string') continue;
        const eventCursor = latest - pending.length + index + 1;
        if (eventCursor <= skipEphemeralThrough && ['text_delta', 'live_stream_event', 'live_stream_snapshot'].includes(rawEvent.type)) continue;
        const event = scopeSharedChatAssets({ ...rawEvent, type: rawEvent.type }, { sessionId, agentId, deviceId, workspaceId });
        const handlers = handlersRef.current;
        // The normal reducers retain session-owned messages, tools, and stream frames.
        if (handlers.handleLiveStreamEnvelopeEvent(event, sessionId)) continue;
        if (handlers.handleToolTimelineEvent(event, event.type, sessionId)) continue;
        handlers.handleMessageStreamEvent(event, sessionId);
      }
    };
    const unsubscribe = sessionEventsManager.subscribe(changedSessionId => {
      if (changedSessionId !== sessionId || disposed) return;
      consume();
      const latest = sessionEventsManager.getSessionEvents(sessionId).at(-1)?.type;
      if (typeof latest === 'string' && !['text_delta', 'live_stream_event', 'live_stream_snapshot', 'output', 'error_output'].includes(latest)) scheduleRefresh();
    });
    const unsubscribeConnection = sessionEventsManager.subscribeToConnectionState((changedSessionId, state) => {
      if (changedSessionId === sessionId && state === 'connected') scheduleRefresh();
    });
    const release = sessionEventsManager.retainSession(sessionId, agentId, { deviceId, workspaceId });
    void refresh();
    return () => {
      disposed = true;
      unsubscribe();
      unsubscribeConnection();
      release();
      if (timer !== undefined) clearTimeout(timer);
      if (streamingThrottleRef.current) clearTimeout(streamingThrottleRef.current);
    };
  }, [sessionId, agentId, deviceId, workspaceId, publish]);

  useEffect(() => {
    if (participant.isActive) void sessionEventsManager.subscribeToSession(sessionId, agentId, { deviceId, workspaceId })
      .catch(error => console.warn('[SharedChatParticipant] Failed to resume session stream', { sessionId, error }));
  }, [participant.isActive, sessionId, agentId, deviceId, workspaceId]);

  useEffect(() => { publish(); }, [streamingOutput, publish]);
  return null;
}
