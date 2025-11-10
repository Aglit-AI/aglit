import { inject, injectable } from 'tsyringe';

import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

import { broadcastToSubscribers, getActiveProviderInvocations, getProviderInvocationEntry } from '../session/session-orchestrator-service';
import { LiveStreamEventStore } from './live-stream-event-store';

@injectable()
export class LiveStreamBroadcaster {
  constructor(
    @inject(LiveStreamEventStore)
    private readonly liveStreamEventStore: LiveStreamEventStore
  ) {}

  async publish(agentId: string, sessionId: string, event: LiveStreamEvent): Promise<void> {
    if (!agentId || !sessionId) {
      return;
    }

    // Debug logging to detect duplicate publications
    if (event.type === 'terminal_stream_data') {
      const framePreview = event.frame ? (event.frame.length > 50 ? event.frame.substring(0, 50) + '...' : event.frame) : '';
      console.log(`[LiveStreamBroadcaster] Publishing ${event.type} for ${event.streamId}: ${JSON.stringify(framePreview)}`);
    }

    try {
      await this.liveStreamEventStore.appendEvent(agentId, sessionId, event);
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamBroadcaster] Failed to append event for ${agentId}/${sessionId}:`,
        error
      );
    }

    try {
      // Find the streamId for this session
      const activeSessions = getActiveProviderInvocations();
      const session = activeSessions.find(s => s.sessionId === sessionId);

      // Debug logging for terminal events
      if (event.type === 'terminal_stream_data') {
        console.log(`[LiveStreamBroadcaster] Looking up session for terminal event:`, {
          sessionId,
          foundSession: !!session,
          sessionStreamId: session?.streamId,
          activeSessionsCount: activeSessions.length,
          activeSessionIds: activeSessions.map(s => ({ sid: s.sessionId, streamId: s.streamId }))
        });
      }

      if (session) {
        const entry = getProviderInvocationEntry(session.streamId);
        const eventPayload = {
          type: 'live_stream_event',
          sessionId,
          agentId,
          event,
        };

        // Check if there are subscribers (reconnected per-session event streams)
        const hasSubscribers = entry?.subscribers && entry.subscribers.size > 0;
        const hasWriteEvent = typeof entry?.writeEvent === 'function';

        // Debug logging for first few events
        if (event.type === 'terminal_stream_data') {
          console.log(`[LiveStreamBroadcaster] Emitting terminal event:`, {
            streamId: session.streamId,
            subscriberCount: entry?.subscribers?.size ?? 0,
            hasWriteEvent,
            willBroadcast: hasSubscribers ? 'subscribers' : hasWriteEvent ? 'writeEvent' : 'none'
          });
        }

        if (entry?.writeEvent) {
          entry.writeEvent(eventPayload);
        }
        if (hasSubscribers) {
          broadcastToSubscribers(session.streamId, eventPayload);
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamBroadcaster] Failed to broadcast event for ${agentId}/${sessionId}:`,
        error
      );
    }
  }
}
