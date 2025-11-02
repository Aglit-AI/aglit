import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

export interface LiveStreamChannelContext {
  agentId: string;
  sessionId: string;
}

export interface LiveStreamChannel {
  readonly name: string;
  readonly eventTypes: ReadonlySet<string>;
  handle(
    eventType: string,
    payload: Record<string, unknown> | null | undefined,
    raw: Record<string, unknown> | null | undefined,
    context: LiveStreamChannelContext
  ): Promise<LiveStreamEvent[] | LiveStreamEvent | null>;
}
