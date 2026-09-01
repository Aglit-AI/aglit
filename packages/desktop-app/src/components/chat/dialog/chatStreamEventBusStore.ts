import { useEffect, useRef } from 'react';

import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';

export type ChatStreamEventPayload = {
  type: string;
} & Record<string, unknown>;

export type ChatStreamEventEnvelope = {
  id: number;
  ownerId: string | null;
  sessionId: string;
  event: ChatStreamEventPayload;
  normalizedEventType: string;
  receivedAt: number;
};

type ChatStreamEventBusState = {
  lastEventId: number;
  events: ChatStreamEventEnvelope[];
  publishEvent: (
    sessionId: string,
    event: ChatStreamEventPayload,
    ownerId?: string | null
  ) => void;
  getEventsAfter: (eventId: number) => ChatStreamEventEnvelope[];
  clearSession: (sessionId: string) => void;
};

const MAX_BUFFERED_EVENTS = 1500;

export const useChatStreamEventBusStore = create<ChatStreamEventBusState>()(
  subscribeWithSelector((set, get) => ({
    lastEventId: 0,
    events: [],
    publishEvent: (sessionId, event, ownerId) => {
      const trimmedSessionId = sessionId.trim();
      if (!trimmedSessionId) {
        return;
      }
      const nextId = get().lastEventId + 1;
      const normalizedEventType =
        event.type === 'tool_started'
          ? 'tool_start'
          : typeof event.type === 'string'
            ? event.type
            : '';
      const nextEnvelope: ChatStreamEventEnvelope = {
        id: nextId,
        ownerId: typeof ownerId === 'string' && ownerId.trim().length > 0 ? ownerId.trim() : null,
        sessionId: trimmedSessionId,
        event,
        normalizedEventType,
        receivedAt: Date.now(),
      };
      set(state => {
        const nextEvents = [...state.events, nextEnvelope];
        const overflowCount = Math.max(0, nextEvents.length - MAX_BUFFERED_EVENTS);
        return {
          lastEventId: nextId,
          events: overflowCount > 0 ? nextEvents.slice(overflowCount) : nextEvents,
        };
      });
    },
    getEventsAfter: eventId => {
      const events = get().events;
      if (events.length === 0) {
        return [];
      }
      return events.filter(entry => entry.id > eventId);
    },
    clearSession: sessionId => {
      const trimmedSessionId = sessionId.trim();
      if (!trimmedSessionId) {
        return;
      }
      set(state => ({
        events: state.events.filter(entry => entry.sessionId !== trimmedSessionId),
      }));
    },
  }))
);

export const publishChatStreamEvent = (
  sessionId: string,
  event: ChatStreamEventPayload,
  ownerId?: string | null
): void => {
  useChatStreamEventBusStore.getState().publishEvent(sessionId, event, ownerId);
};

export const useChatStreamEventSubscription = (
  handler: (envelope: ChatStreamEventEnvelope) => void
): void => {
  const cursorRef = useRef<number>(useChatStreamEventBusStore.getState().lastEventId);

  useEffect(() => {
    const unsubscribe = useChatStreamEventBusStore.subscribe(
      state => state.lastEventId,
      nextEventId => {
        if (nextEventId <= cursorRef.current) {
          return;
        }
        const nextEvents = useChatStreamEventBusStore.getState().getEventsAfter(cursorRef.current);
        if (nextEvents.length === 0) {
          cursorRef.current = nextEventId;
          return;
        }
        for (const envelope of nextEvents) {
          // Claim the event before invoking consumers. A terminal-event handler can
          // synchronously publish a follow-up update, which re-enters this subscriber.
          // Leaving the cursor behind until after the callback makes that nested publish
          // replay the same session_stop/session_end event until the stack overflows.
          cursorRef.current = envelope.id;
          handler(envelope);
        }
      }
    );
    return () => {
      unsubscribe();
    };
  }, [handler]);
};
