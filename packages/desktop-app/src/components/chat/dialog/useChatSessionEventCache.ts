import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { SessionConversation, SessionMessage } from '@aglit-ai/types';

import {
  areConversationsEquivalent,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import {
  CLIENT_MESSAGE_ID_KEY,
  buildConversationFromEvents,
  buildMessageSignature,
  ensureClientMessageId,
  ensureDate,
  insertSessionEventByTimestamp,
  stripConversationSnapshots,
  type SessionContextSnapshot,
  type SessionEvent,
} from './chatDialogStateHelpers';
import { normalizeConversationToolExecutions } from './chatDialogStateHistory';

type UseChatSessionEventCacheParams = {
  sessionContextRef: MutableRefObject<Record<string, SessionContextSnapshot>>;
  sessionEventsRef: MutableRefObject<Record<string, SessionEvent[]>>;
  sessionIdRef: MutableRefObject<string | null>;
  pendingClientMessagesRef: MutableRefObject<Record<string, SessionMessage[]>>;
  setCurrentSession: Dispatch<SetStateAction<SessionConversation | null>>;
  onConversationRebuilt?: (
    targetSessionId: string,
    context: SessionContextSnapshot,
    conversation: SessionConversation
  ) => void;
};

type UseChatSessionEventCacheResult = {
  rebuildConversationFromEvents: (targetSessionId: string) => void;
  appendPendingMessages: (targetSessionId: string) => void;
  appendMessageToSessionEvents: (targetSessionId: string, message: SessionMessage) => string;
  removeMessageFromSessionEvents: (
    targetSessionId: string,
    clientMessageId: string | null | undefined
  ) => void;
};

const getMessageFromEvent = (event: SessionEvent): SessionMessage | null =>
  event.kind === 'message' ? event.message : null;

const getClientMessageId = (message: SessionMessage): string | null => {
  const withClientId = message as SessionMessage & {
    [CLIENT_MESSAGE_ID_KEY]?: string;
  };
  const clientMessageId = withClientId[CLIENT_MESSAGE_ID_KEY];
  return typeof clientMessageId === 'string' && clientMessageId.length > 0 ? clientMessageId : null;
};

const createMessageEvent = (message: SessionMessage, timestamp: Date): SessionEvent => ({
  kind: 'message',
  timestamp,
  message,
});

const hasFinalAssistantMessage = (messages: SessionMessage[] | undefined): boolean =>
  Array.isArray(messages) &&
  messages.some(message => {
    if (message?.role !== 'assistant') {
      return false;
    }
    const metadata =
      message.metadata && typeof message.metadata === 'object'
        ? (message.metadata as Record<string, unknown>)
        : null;
    return (
      message.messageType === 'message' ||
      metadata?.messageType === 'message' ||
      metadata?.fromRespondToUserTool === true
    );
  });

export const useChatSessionEventCache = ({
  sessionContextRef,
  sessionEventsRef,
  sessionIdRef,
  pendingClientMessagesRef,
  setCurrentSession,
  onConversationRebuilt,
}: UseChatSessionEventCacheParams): UseChatSessionEventCacheResult => {
  const rebuildConversationFromEvents = useCallback(
    (targetSessionId: string) => {
      const context = sessionContextRef.current[targetSessionId];
      if (!context) {
        return;
      }

      const start =
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now();
      const events = sessionEventsRef.current[targetSessionId] ?? [];
      const conversation = stripConversationSnapshots(buildConversationFromEvents(context, events));
      onConversationRebuilt?.(targetSessionId, context, conversation);
      useSessionConversationStore.getState().updateConversation(targetSessionId, conversation);
      const mergedConversation =
        useSessionConversationStore.getState().getConversation(targetSessionId) ?? conversation;

      if (sessionIdRef.current === targetSessionId) {
        setCurrentSession(prev => {
          if (prev && areConversationsEquivalent(prev, mergedConversation)) {
            return prev;
          }
          if (!prev || prev.id !== targetSessionId) {
            return mergedConversation;
          }
          const existingTools = prev.toolExecutions ?? [];
          const nextTools = mergedConversation.toolExecutions ?? [];
          const conversationHasFinalAssistant = hasFinalAssistantMessage(
            mergedConversation.messages
          );
          if (nextTools.length === 0 && existingTools.length > 0) {
            const toolExecutions = conversationHasFinalAssistant
              ? normalizeConversationToolExecutions({
                  toolExecutions: existingTools,
                  messages: mergedConversation.messages ?? [],
                  awaitingUserMessage: true,
                  forceComplete: true,
                })
              : existingTools;
            return {
              ...mergedConversation,
              toolExecutions,
            };
          }
          const nextToolIds = new Set(nextTools.map(tool => tool.id));
          const preservedTools = existingTools.filter(tool => {
            const toolId = tool.id || `${tool.toolName}-${tool.timestamp}`;
            return !nextToolIds.has(toolId);
          });
          if (preservedTools.length === 0) {
            return mergedConversation;
          }
          const normalizedPreservedTools = conversationHasFinalAssistant
            ? normalizeConversationToolExecutions({
                toolExecutions: preservedTools,
                messages: mergedConversation.messages ?? [],
                awaitingUserMessage: true,
                forceComplete: true,
              })
            : preservedTools;
          return {
            ...mergedConversation,
            toolExecutions: [...nextTools, ...normalizedPreservedTools],
          };
        });
      }

      const end =
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now();
      if (end - start > 50) {
        console.debug('[ChatDialog] Conversation rebuild duration', {
          sessionId: targetSessionId,
          eventsCount: events.length,
          durationMs: Math.round(end - start),
        });
      }
    },
    [sessionContextRef, sessionEventsRef, sessionIdRef, setCurrentSession, onConversationRebuilt]
  );

  const appendPendingMessages = useCallback(
    (targetSessionId: string) => {
      if (!targetSessionId) {
        return;
      }

      const pendingMessages = pendingClientMessagesRef.current[targetSessionId];
      if (!pendingMessages || pendingMessages.length === 0) {
        return;
      }

      const existingEvents = sessionEventsRef.current[targetSessionId] ?? [];
      const existingSignatures = new Set<string>();
      const existingClientIds = new Set<string>();
      existingEvents.forEach(event => {
        const message = getMessageFromEvent(event);
        if (!message) {
          return;
        }
        existingSignatures.add(buildMessageSignature(message));
        const clientId = getClientMessageId(message);
        if (clientId) {
          existingClientIds.add(clientId);
        }
      });

      const toAppend: SessionEvent[] = [];
      const remaining: SessionMessage[] = [];
      pendingMessages.forEach(message => {
        const signature = buildMessageSignature(message);
        const clientId = ensureClientMessageId(message);
        if (existingClientIds.has(clientId) || existingSignatures.has(signature)) {
          return;
        }
        existingClientIds.add(clientId);
        existingSignatures.add(signature);
        const timestamp = ensureDate(message.timestamp);
        toAppend.push(
          createMessageEvent(
            {
              ...message,
              timestamp,
            },
            timestamp
          )
        );
        remaining.push(message);
      });

      if (toAppend.length > 0) {
        let nextEvents = existingEvents;
        toAppend.forEach(event => {
          nextEvents = insertSessionEventByTimestamp(nextEvents, event);
        });
        sessionEventsRef.current[targetSessionId] = nextEvents;
      }

      if (remaining.length > 0) {
        pendingClientMessagesRef.current[targetSessionId] = remaining;
      } else {
        delete pendingClientMessagesRef.current[targetSessionId];
      }
    },
    [pendingClientMessagesRef, sessionEventsRef]
  );

  const appendMessageToSessionEvents = useCallback(
    (targetSessionId: string, message: SessionMessage): string => {
      if (!targetSessionId) {
        return ensureClientMessageId(message);
      }
      const timestamp = ensureDate(message.timestamp);
      const nextMessage: SessionMessage = {
        ...message,
        timestamp,
      };
      const clientMessageId = ensureClientMessageId(nextMessage);
      const nextSignature = buildMessageSignature(nextMessage);
      const existingEvents = sessionEventsRef.current[targetSessionId] ?? [];
      const alreadyInEvents = existingEvents.some(event => {
        const existingMessage = getMessageFromEvent(event);
        if (!existingMessage) {
          return false;
        }
        const existingClientId = getClientMessageId(existingMessage);
        if (existingClientId && existingClientId === clientMessageId) {
          return true;
        }
        return buildMessageSignature(existingMessage) === nextSignature;
      });
      if (alreadyInEvents) {
        return clientMessageId;
      }
      sessionEventsRef.current[targetSessionId] = insertSessionEventByTimestamp(
        existingEvents,
        createMessageEvent(nextMessage, timestamp)
      );
      return clientMessageId;
    },
    [sessionEventsRef]
  );

  const removeMessageFromSessionEvents = useCallback(
    (targetSessionId: string, clientMessageId: string | null | undefined) => {
      if (!targetSessionId || !clientMessageId) {
        return;
      }
      const existingEvents = sessionEventsRef.current[targetSessionId] ?? [];
      const filteredEvents = existingEvents.filter(event => {
        const existingMessage = getMessageFromEvent(event);
        if (!existingMessage) {
          return true;
        }
        return getClientMessageId(existingMessage) !== clientMessageId;
      });
      if (filteredEvents.length === existingEvents.length) {
        return;
      }
      sessionEventsRef.current[targetSessionId] = filteredEvents;
    },
    [sessionEventsRef]
  );

  return {
    rebuildConversationFromEvents,
    appendPendingMessages,
    appendMessageToSessionEvents,
    removeMessageFromSessionEvents,
  };
};
