import { injectable } from 'tsyringe';

import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

import { sanitizeStreamId } from '../../../utils/stream-snapshot-utils';
import type { LiveStreamChannel, LiveStreamChannelContext } from './live-stream-channel';

const EVENT_TYPES = new Set<string>(['annotation_stream', 'image_annotation_stream']);

@injectable()
export class AnnotationLiveStreamChannel implements LiveStreamChannel {
  readonly name = 'image_annotation';
  readonly eventTypes = EVENT_TYPES;

  async handle(
    eventType: string,
    payload: Record<string, unknown> | null | undefined,
    _raw: Record<string, unknown> | null | undefined,
    context: LiveStreamChannelContext
  ): Promise<LiveStreamEvent | LiveStreamEvent[] | null> {
    if (eventType !== 'annotation_stream' && eventType !== 'image_annotation_stream') {
      return null;
    }

    const data = payload ?? {};
    const streamId = this.resolveStreamId(context.sessionId, data);
    const streamName = this.resolveStreamName(data);
    const timestamp = this.resolveTimestamp(data);
    const message = this.buildAnnotationMessage(data, streamName);

    return {
      type: eventType,
      streamId,
      streamName,
      frame: message,
      timestamp,
    };
  }

  private resolveStreamId(sessionId: string, payload: Record<string, unknown>): string {
    const direct = payload.streamId;
    if (typeof direct === 'string' && direct.trim().length > 0) {
      return direct.trim();
    }

    const annotationId = this.resolveAnnotationId(payload);
    const sanitized = sanitizeStreamId(annotationId);
    return `${sessionId}:${sanitized}`;
  }

  private resolveAnnotationId(payload: Record<string, unknown>): string {
    if (typeof payload.annotationId === 'string' && payload.annotationId.trim().length > 0) {
      return payload.annotationId.trim();
    }
    if (typeof payload.id === 'string' && payload.id.trim().length > 0) {
      return payload.id.trim();
    }
    return `annotation_${Date.now()}`;
  }

  private resolveStreamName(payload: Record<string, unknown>): string {
    if (typeof payload.label === 'string' && payload.label.trim().length > 0) {
      return payload.label.trim();
    }
    if (typeof payload.text === 'string' && payload.text.trim().length > 0) {
      return payload.text.trim();
    }
    return 'Annotation';
  }

  private resolveTimestamp(payload: Record<string, unknown>): number {
    const direct = payload.timestamp;
    if (typeof direct === 'number' && Number.isFinite(direct)) {
      return direct;
    }
    if (typeof direct === 'string' && direct.trim().length > 0) {
      const parsed = Date.parse(direct);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
    }
    return Date.now();
  }

  private buildAnnotationMessage(payload: Record<string, unknown>, streamName: string): string {
    const baseParts: string[] = [`${streamName} annotation recorded.`];

    if (typeof payload.text === 'string' && payload.text.trim().length > 0) {
      baseParts.push(`Text: ${payload.text.trim()}`);
    }

    if (payload.boundingBox && typeof payload.boundingBox === 'object') {
      baseParts.push('Bounding box captured.');
    }

    if (payload.normalizedBoundingBox && typeof payload.normalizedBoundingBox === 'object') {
      baseParts.push('Normalized coordinates stored.');
    }

    return baseParts.join(' ');
  }
}
