import { injectable } from 'tsyringe';

import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

import { sanitizeStreamId } from '../../../utils/stream-snapshot-utils';
import type { LiveStreamChannel, LiveStreamChannelContext } from './live-stream-channel';

const EVENT_TYPES = new Set<string>([
  'browser_stream_begin',
  'browser_stream_frame',
  'browser_stream_end',
  'browser_console_stream_begin',
  'browser_console_stream_frame',
  'browser_console_stream_end',
]);

@injectable()
export class BrowserLiveStreamChannel implements LiveStreamChannel {
  readonly name = 'browser';
  readonly eventTypes = EVENT_TYPES;

  async handle(
    eventType: string,
    payload: Record<string, unknown> | null | undefined,
    _raw: Record<string, unknown> | null | undefined,
    context: LiveStreamChannelContext
  ): Promise<LiveStreamEvent | LiveStreamEvent[] | null> {
    if (!EVENT_TYPES.has(eventType)) {
      return null;
    }

    const data = payload ?? {};
    const streamId = this.resolveStreamId(context.sessionId, data, eventType);
    const streamName = this.resolveStreamName(data, eventType);
    const timestamp = this.resolveTimestamp(data);

    if (eventType === 'browser_stream_frame') {
      const frameData = typeof data.frame === 'string' ? data.frame : null;
      if (!frameData) {
        return null;
      }

      const format = this.resolveFormat(data);
      const frame = this.buildImageFrame(format, frameData);

      return {
        type: eventType,
        streamId,
        streamName,
        frame,
        timestamp,
      };
    }

    if (eventType === 'browser_stream_begin') {
      return {
        type: eventType,
        streamId,
        streamName,
        frame: `${streamName} stream starting…`,
        timestamp,
      };
    }

    if (eventType === 'browser_stream_end') {
      const reason = typeof data.reason === 'string' ? data.reason : null;
      const message =
        typeof data.message === 'string'
          ? data.message
          : reason === 'error'
            ? `${streamName} stream ended due to an error.`
            : `${streamName} stream ended.`;
      return {
        type: eventType,
        streamId,
        streamName,
        frame: message,
        timestamp,
      };
    }

    if (eventType === 'browser_console_stream_begin') {
      return {
        type: eventType,
        streamId,
        streamName,
        frame: `${streamName} console stream starting…`,
        timestamp,
      };
    }

    if (eventType === 'browser_console_stream_frame') {
      const text = typeof data.text === 'string' ? data.text : '';
      return {
        type: eventType,
        streamId,
        streamName,
        frame: text,
        timestamp,
      };
    }

    if (eventType === 'browser_console_stream_end') {
      const message =
        typeof data.message === 'string'
          ? data.message
          : `${streamName} console stream ended.`;
      return {
        type: eventType,
        streamId,
        streamName,
        frame: message,
        timestamp,
      };
    }

    return null;
  }

  private resolveStreamId(
    sessionId: string,
    payload: Record<string, unknown>,
    eventType: string
  ): string {
    const direct = payload?.streamId;
    if (typeof direct === 'string' && direct.trim().length > 0) {
      return direct.trim();
    }

    const baseName = this.resolveStreamName(payload, eventType);
    const sanitized = sanitizeStreamId(baseName.toLowerCase().replace(/\s+/g, '_'));
    return `${sessionId}:${sanitized}`;
  }

  private resolveStreamName(payload: Record<string, unknown>, eventType: string): string {
    if (typeof payload.toolName === 'string' && payload.toolName.trim().length > 0) {
      return payload.toolName.trim();
    }

    if (typeof payload.label === 'string' && payload.label.trim().length > 0) {
      return payload.label.trim();
    }

    if (eventType.startsWith('browser_console')) {
      return 'Browser Console';
    }

    return 'Browser';
  }

  private resolveTimestamp(payload: Record<string, unknown>): number {
    const fromMetadata = this.extractNumber(
      payload?.metadata && typeof payload.metadata === 'object'
        ? (payload.metadata as Record<string, unknown>).sentAt
        : undefined
    );
    if (fromMetadata) {
      return fromMetadata;
    }

    const direct = this.extractNumber(payload.timestamp);
    if (direct) {
      return direct;
    }

    return Date.now();
  }

  private extractNumber(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = Date.parse(value);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
    }

    return null;
  }

  private resolveFormat(payload: Record<string, unknown>): string {
    const rawFormat = typeof payload.format === 'string' ? payload.format.trim() : '';
    if (!rawFormat) {
      return 'image/jpeg';
    }
    if (rawFormat.includes('/')) {
      return rawFormat;
    }
    return `image/${rawFormat}`;
  }

  private buildImageFrame(format: string, base64: string): string {
    const normalizedFormat = format.startsWith('image/') ? format : `image/${format}`;
    return `data:${normalizedFormat};base64,${base64}`;
  }
}
