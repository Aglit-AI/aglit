import { injectable } from 'tsyringe';

import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

import { sanitizeStreamId } from '../../../utils/stream-snapshot-utils';
import type { LiveStreamChannel, LiveStreamChannelContext } from './live-stream-channel';

const EVENT_TYPES = new Set<string>([
  'browser_stream_begin',
  'browser_stream_frame',
  'browser_stream_end',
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
      const frameData = this.resolveFrameData(data);
      if (!frameData) {
        return null;
      }

      // If frame is a session asset path, create a media object for proper rendering
      let frameMedia: LiveStreamEvent['media'] | undefined = undefined;
      if (frameData.startsWith('aglit-session://')) {
        const formatValue = typeof data.format === 'string' ? data.format.trim() : '';
        const mimeType = formatValue
          ? formatValue.startsWith('image/') || formatValue.startsWith('video/')
            ? formatValue
            : `image/${formatValue}`
          : 'image/jpeg';

        frameMedia = {
          kind: 'image',
          path: frameData,
          mimeType,
          label: streamName,
          metadata: data.metadata && typeof data.metadata === 'object'
            ? (data.metadata as Record<string, unknown>)
            : null,
        };
      }

      return {
        type: eventType,
        streamId,
        streamName,
        frame: frameData,
        timestamp,
        ...(frameMedia ? { media: frameMedia } : {}),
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

  private resolveFrameData(payload: Record<string, unknown>): string | null {
    const rawFrame = typeof payload.frame === 'string' ? payload.frame : null;
    if (!rawFrame) {
      return null;
    }

    // If frame is already a session asset path, return it as-is
    if (rawFrame.startsWith('aglit-session://')) {
      return rawFrame;
    }

    // Otherwise treat as base64 and build data URI
    const format = this.resolveFormat(payload);
    return this.buildImageFrame(format, rawFrame);
  }

  private buildImageFrame(format: string, base64: string): string {
    const normalizedFormat = format.startsWith('image/') ? format : `image/${format}`;
    return `data:${normalizedFormat};base64,${base64}`;
  }
}
