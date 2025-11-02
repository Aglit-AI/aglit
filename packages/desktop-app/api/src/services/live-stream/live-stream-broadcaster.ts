import { inject, injectable } from 'tsyringe';

import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

import { emitEventToSession } from '../session/session-orchestrator-service';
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

    try {
      await this.liveStreamEventStore.appendEvent(agentId, sessionId, event);
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamBroadcaster] Failed to append event for ${agentId}/${sessionId}:`,
        error
      );
    }

    try {
      emitEventToSession(sessionId, {
        type: 'live_stream_event',
        sessionId,
        agentId,
        event,
      });
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamBroadcaster] Failed to broadcast event for ${agentId}/${sessionId}:`,
        error
      );
    }
  }
}
