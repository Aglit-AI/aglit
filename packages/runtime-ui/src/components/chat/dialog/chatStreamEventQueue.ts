import { useEffect, useEffectEvent } from 'react';

type ChatStreamEventPayload = {
  type: string;
} & Record<string, unknown>;

export type ChatStreamEventEnvelope = {
  sessionId: string;
  event: ChatStreamEventPayload;
  normalizedEventType: string;
};

const EVENT_PROCESSING_BUDGET_MS = 5;

/** Pending events belong to one mounted chat, including across its session ID changes. */
export function createChatStreamEventQueue() {
  let pending: ChatStreamEventEnvelope[] = [];
  let batch: ChatStreamEventEnvelope[] = [];
  let nextEvent = 0;
  let notify: (() => void) | null = null;

  return {
    publish(sessionId: string, event: ChatStreamEventPayload) {
      const key = sessionId.trim();
      if (!key) return;

      pending.push({
        sessionId: key,
        event,
        normalizedEventType: event.type === 'tool_started' ? 'tool_start' : event.type,
      });
      notify?.();
    },
    subscribe(handler: (envelope: ChatStreamEventEnvelope) => void) {
      let disposed = false;
      let scheduled = false;
      let continuation: ReturnType<typeof setTimeout> | null = null;

      const flush = () => {
        if (disposed) return;
        continuation = null;

        if (nextEvent === batch.length) {
          batch = pending;
          pending = [];
          nextEvent = 0;
        }

        const deadline = performance.now() + EVENT_PROCESSING_BUDGET_MS;
        try {
          while (!disposed && nextEvent < batch.length) {
            handler(batch[nextEvent++]);
            if (performance.now() >= deadline) break;
          }
        } finally {
          if (nextEvent === batch.length) {
            batch = [];
            nextEvent = 0;
          }
          if (!disposed && (batch.length > 0 || pending.length > 0)) {
            // Yield to browser input and paint before draining the next slice.
            continuation = setTimeout(flush, 0);
          } else {
            scheduled = false;
          }
        }
      };

      const schedule = () => {
        if (scheduled || (nextEvent === batch.length && pending.length === 0)) return;
        scheduled = true;
        // A handler can publish a follow-up event. Keep delivery outside the publisher's stack.
        queueMicrotask(flush);
      };

      notify = schedule;
      schedule();
      return () => {
        disposed = true;
        if (notify === schedule) notify = null;
        if (continuation !== null) clearTimeout(continuation);
      };
    },
  };
}

export function useChatStreamEventSubscription(
  queue: ReturnType<typeof createChatStreamEventQueue>,
  handler: (envelope: ChatStreamEventEnvelope) => void,
): void {
  const handleEvent = useEffectEvent(handler);
  useEffect(() => queue.subscribe(envelope => handleEvent(envelope)), [queue]);
}
