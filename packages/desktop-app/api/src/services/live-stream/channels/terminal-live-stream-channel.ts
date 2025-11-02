import { injectable } from 'tsyringe';

import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

import { extractTerminalText, resolveTerminalStreamContext } from '../../../utils/stream-snapshot-utils';
import type { LiveStreamChannel, LiveStreamChannelContext } from './live-stream-channel';

const EVENT_TYPES = new Set<string>([
  'tool_start',
  'tool_complete',
  'tool_error',
  'terminal_stream_data',
  'terminal_stream_disable',
]);

interface ActiveTerminal {
  title: string;
  lastUpdated: number;
}

@injectable()
export class TerminalLiveStreamChannel implements LiveStreamChannel {
  readonly name = 'terminal';
  readonly eventTypes = EVENT_TYPES;

  private readonly activeStreams = new Map<string, ActiveTerminal>();

  async handle(
    eventType: string,
    payload: Record<string, unknown> | null | undefined,
    raw: Record<string, unknown> | null | undefined,
    context: LiveStreamChannelContext
  ): Promise<LiveStreamEvent | LiveStreamEvent[] | null> {
    if (!EVENT_TYPES.has(eventType)) {
      return null;
    }

    const data = payload ?? raw ?? {};
    const terminalContext = resolveTerminalStreamContext(context.sessionId, data);
    if (!terminalContext) {
      return null;
    }

    const { streamId, title, metadata } = terminalContext;
    const normalizedTitle = this.normalizeTitle(title, streamId);
    const timestamp = this.resolveTimestamp(data);

    if (eventType === 'tool_start') {
      if (!this.isInteractiveSession(metadata)) {
        return null;
      }

      if (!this.activeStreams.has(streamId)) {
        this.activeStreams.set(streamId, { title: normalizedTitle, lastUpdated: timestamp });
        return {
          type: 'terminal_stream_start',
          streamId,
          streamName: normalizedTitle,
          frame: `${normalizedTitle} ready.`,
          timestamp,
        };
      }

      return null;
    }

    if (eventType === 'terminal_stream_data') {
      const text = extractTerminalText(data);
      if (!text) {
        return null;
      }

      this.activeStreams.set(streamId, { title: normalizedTitle, lastUpdated: timestamp });

      return {
        type: 'terminal_stream_data',
        streamId,
        streamName: normalizedTitle,
        frame: text,
        timestamp,
      };
    }

    if (eventType === 'terminal_stream_disable') {
      const reason = typeof data.reason === 'string' ? data.reason : null;
      const message =
        reason === 'error'
          ? `${normalizedTitle} encountered an error.`
          : `${normalizedTitle} exited.`;

      this.activeStreams.delete(streamId);

      return {
        type: 'terminal_stream_stop',
        streamId,
        streamName: normalizedTitle,
        frame: message,
        timestamp,
      };
    }

    if (eventType === 'tool_complete' || eventType === 'tool_error') {
      if (!this.activeStreams.has(streamId)) {
        return null;
      }

      const shouldClose = this.isSessionEnding(metadata);
      if (!shouldClose && eventType === 'tool_complete') {
        return null;
      }

      this.activeStreams.delete(streamId);

      const message =
        eventType === 'tool_error'
          ? `${normalizedTitle} terminated with an error.`
          : `${normalizedTitle} session closed.`;

      return {
        type: 'terminal_stream_stop',
        streamId,
        streamName: normalizedTitle,
        frame: message,
        timestamp,
      };
    }

    return null;
  }

  private isInteractiveSession(metadata: Record<string, unknown>): boolean {
    const sessionId = metadata?.terminalSessionId;
    return typeof sessionId === 'string' && sessionId.trim().length > 0;
  }

  private isSessionEnding(metadata: Record<string, unknown>): boolean {
    if (!metadata || typeof metadata !== 'object') {
      return false;
    }

    const sessionClosed = (metadata as Record<string, unknown>).sessionClosed;
    const sessionEnded = (metadata as Record<string, unknown>).sessionEnded;

    return sessionClosed === true || sessionEnded === true;
  }

  private normalizeTitle(title: string, streamId: string): string {
    if (title && title.trim().length > 0) {
      return title.trim();
    }

    const trimmed = streamId.trim();
    return trimmed.length > 0 ? `Terminal ${trimmed}` : 'Terminal';
  }

  private resolveTimestamp(payload: Record<string, unknown>): number {
    const fromPayload = this.extractNumber(payload.timestamp);
    if (fromPayload !== null) {
      return fromPayload;
    }

    if (payload.metadata && typeof payload.metadata === 'object') {
      const metadataTimestamp = this.extractNumber(
        (payload.metadata as Record<string, unknown>).timestamp
      );
      if (metadataTimestamp !== null) {
        return metadataTimestamp;
      }
    }

    return Date.now();
  }

  private extractNumber(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = Number(value);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
      const asDate = Date.parse(value);
      if (!Number.isNaN(asDate)) {
        return asDate;
      }
    }

    return null;
  }
}
