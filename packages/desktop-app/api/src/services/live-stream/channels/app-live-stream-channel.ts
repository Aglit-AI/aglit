import { injectable } from 'tsyringe';

import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

import { deriveDesktopStreamId } from '../../provider-invocation/execution/utils/tool-event-utils';
import type { LiveStreamChannel, LiveStreamChannelContext } from './live-stream-channel';

const EVENT_TYPES = new Set<string>([
  'app_stream_begin',
  'app_stream_frame',
  'app_stream_end',
]);

@injectable()
export class AppLiveStreamChannel implements LiveStreamChannel {
  readonly name = 'app';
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
    const streamId = this.resolveStreamId(context.sessionId, data);
    const streamName = this.resolveStreamName(data);
    const timestamp = this.resolveTimestamp(data);
    const media = this.extractMedia(data);

    if (eventType === 'app_stream_frame') {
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

    if (eventType === 'app_stream_begin') {
      const windowIndex = this.extractNumber(data.windowIndex);
      const suffix = windowIndex !== null ? `Window #${windowIndex + 1}` : 'Window';
      return {
        type: eventType,
        streamId,
        streamName,
        frame: `${streamName} ${suffix} starting…`,
        timestamp,
        ...(media ? { media } : {}),
      };
    }

    if (eventType === 'app_stream_end') {
      const reason = typeof data.reason === 'string' ? data.reason : null;
      const message =
        typeof data.message === 'string'
          ? data.message
          : reason === 'error'
            ? `${streamName} stream encountered an error.`
            : reason === 'window_not_found'
              ? `${streamName} stream ended (window not found).`
              : `${streamName} stream ended.`;
      return {
        type: eventType,
        streamId,
        streamName,
        frame: message,
        timestamp,
        ...(media ? { media } : {}),
      };
    }

    return null;
  }

  private resolveStreamId(sessionId: string, payload: Record<string, unknown>): string {
    const direct = payload.streamId;
    if (typeof direct === 'string' && direct.trim().length > 0) {
      return direct.trim();
    }

    return deriveDesktopStreamId(sessionId, payload as Record<string, unknown>);
  }

  private resolveStreamName(payload: Record<string, unknown>): string {
    if (typeof payload.label === 'string' && payload.label.trim().length > 0) {
      return payload.label.trim();
    }

    if (typeof payload.toolName === 'string' && payload.toolName.trim().length > 0) {
      return payload.toolName.trim();
    }

    if (typeof payload.windowName === 'string' && payload.windowName.trim().length > 0) {
      return payload.windowName.trim();
    }

    if (typeof payload.appBundleId === 'string' && payload.appBundleId.trim().length > 0) {
      return payload.appBundleId.trim();
    }

    return 'App';
  }

  private resolveTimestamp(payload: Record<string, unknown>): number {
    const fromMetadata = this.extractNumber(
      payload?.metadata && typeof payload.metadata === 'object'
        ? (payload.metadata as Record<string, unknown>).sentAt
        : undefined
    );
    if (fromMetadata !== null) {
      return fromMetadata;
    }

    const direct = this.extractNumber(payload.timestamp);
    if (direct !== null) {
      return direct;
    }

    return Date.now();
  }

  private resolveFrameData(payload: Record<string, unknown>): string | null {
    const rawFrame =
      typeof payload.frame === 'string'
        ? payload.frame
        : typeof payload.data === 'string'
          ? payload.data
          : null;
    if (!rawFrame) {
      return null;
    }

    // If frame is already a session asset path, return it as-is
    if (rawFrame.startsWith('aglit-session://')) {
      return rawFrame;
    }

    // Otherwise, it's base64 data - wrap it in a data URI
    const formatValue = typeof payload.format === 'string' ? payload.format.trim() : '';
    const normalizedFormat = formatValue
      ? formatValue.startsWith('image/') || formatValue.startsWith('video/')
        ? formatValue
        : `image/${formatValue}`
      : 'image/jpeg';

    return `data:${normalizedFormat};base64,${rawFrame}`;
  }

  private extractMedia(payload: Record<string, unknown>): LiveStreamEvent['media'] | undefined {
    const rawMedia = payload.media;
    if (!rawMedia || typeof rawMedia !== 'object') {
      return undefined;
    }

    const kind = (rawMedia as Record<string, unknown>).kind;
    if (kind === 'video' || kind === 'image') {
      const path = (rawMedia as Record<string, unknown>).path;
      if (typeof path === 'string' && path.trim().length > 0) {
        return {
          kind,
          path: path,
          mimeType:
            typeof (rawMedia as Record<string, unknown>).mimeType === 'string'
              ? ((rawMedia as Record<string, unknown>).mimeType as string)
              : kind === 'video'
                ? 'video/mp4'
                : 'image/png',
          label:
            typeof (rawMedia as Record<string, unknown>).label === 'string'
              ? ((rawMedia as Record<string, unknown>).label as string)
              : null,
          metadata:
            (rawMedia as Record<string, unknown>).metadata &&
            typeof (rawMedia as Record<string, unknown>).metadata === 'object'
              ? ((rawMedia as Record<string, unknown>).metadata as Record<string, unknown>)
              : null,
        };
      }
    }

    

    if (kind === 'text') {
      const textValue = (rawMedia as Record<string, unknown>).text;
      if (typeof textValue === 'string') {
        return {
          kind: 'text',
          text: textValue,
          label:
            typeof (rawMedia as Record<string, unknown>).label === 'string'
              ? ((rawMedia as Record<string, unknown>).label as string)
              : null,
          metadata:
            (rawMedia as Record<string, unknown>).metadata &&
            typeof (rawMedia as Record<string, unknown>).metadata === 'object'
              ? ((rawMedia as Record<string, unknown>).metadata as Record<string, unknown>)
              : null,
        };
      }
    }

    return undefined;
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
    }

    return null;
  }
}
