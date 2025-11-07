import { injectable } from 'tsyringe';

import type { LiveStreamEvent, LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';

import { sanitizeStreamId } from '../../../utils/stream-snapshot-utils';
import type { LiveStreamChannel, LiveStreamChannelContext } from './live-stream-channel';

type AssetAction = 'screenshot' | 'start-recording' | 'stop-recording';

interface AssetEvent {
  callId?: string;
  title?: string;
  status: 'running' | 'ended' | 'error';
  message?: string;
  media: LiveStreamMedia;
}

interface SessionAssetState {
  nextIndex: number;
  streamIndices: Map<string, number>;
  callIdToStream: Map<string, string>;
}

const TOOL_COMPLETE_EVENT = 'tool_complete';
const ASSET_EVENT_TYPE = 'asset_stream_update';

@injectable()
export class AssetLiveStreamChannel implements LiveStreamChannel {
  readonly name = 'asset';
  readonly eventTypes = new Set<string>([TOOL_COMPLETE_EVENT]);

  private readonly sessionState = new Map<string, SessionAssetState>();

  async handle(
    eventType: string,
    payload: Record<string, unknown> | null | undefined,
    _raw: Record<string, unknown> | null | undefined,
    context: LiveStreamChannelContext
  ): Promise<LiveStreamEvent | LiveStreamEvent[] | null> {
    if (eventType !== TOOL_COMPLETE_EVENT) {
      return null;
    }

    const asset = this.extractAssetEvent(payload);
    if (!asset) {
      return null;
    }

    const state = this.getSessionState(context.sessionId);
    let streamId: string;
    let streamIndex: number;

    if (asset.callId && state.callIdToStream.has(asset.callId)) {
      streamId = state.callIdToStream.get(asset.callId)!;
      streamIndex = state.streamIndices.get(streamId)!;
    } else {
      streamIndex = state.nextIndex + 1;
      state.nextIndex = streamIndex;
      const suffix = sanitizeStreamId(`asset_${streamIndex}`);
      streamId = `${context.sessionId}:${suffix}`;
      state.streamIndices.set(streamId, streamIndex);
      if (asset.callId) {
        state.callIdToStream.set(asset.callId, streamId);
      }
    }

    const streamName =
      asset.title?.trim().length ? asset.title.trim() : `Asset Stream #${streamIndex}`;

    return {
      type: ASSET_EVENT_TYPE,
      streamId,
      streamName,
      frame: asset.message,
      media: asset.media,
      status: asset.status,
      timestamp: Date.now(),
    };
  }

  private getSessionState(sessionId: string): SessionAssetState {
    let state = this.sessionState.get(sessionId);
    if (!state) {
      state = {
        nextIndex: 0,
        streamIndices: new Map(),
        callIdToStream: new Map(),
      };
      this.sessionState.set(sessionId, state);
    }
    return state;
  }

  private extractAssetEvent(
    payload: Record<string, unknown> | null | undefined
  ): AssetEvent | null {
    if (!payload || typeof payload !== 'object') {
      return null;
    }

    const metadata = asRecord(payload.metadata);
    const resultRecord = asRecord(payload.result);
    const resultMeta = asRecord(resultRecord?._meta);
    const payloadMeta = asRecord((payload as Record<string, unknown>)._meta);
    const records = collectMetadataRecords(metadata, payloadMeta, resultRecord, resultMeta);

    if (records.length === 0) {
      return null;
    }

    const callId = stringFrom(metadata, 'callId');
    const streamLabel =
      stringFrom(metadata, 'streamLabel') ||
      stringFrom(metadata, 'label') ||
      stringFrom(resultRecord, 'label') ||
      stringFrom(payload, 'toolName');

    const isRecordingFlag = booleanFrom(records, 'isRecording');
    const recordingPath = pickString(records, [
      'recordingPath',
      'sessionAssetUri',
      'outputPath',
      'fileUri',
      'sharedPath',
      'uri',
    ]);
    const screenshotPath = pickString(records, [
      'sessionAssetUri',
      'screenshotPath',
      'latestScreenshot',
      'fileUri',
      'sharedPath',
      'outputPath',
      'uri',
    ]);
    const thumbnailPath = pickString(records, ['thumbnailPath', 'thumbnail']);

    let action: AssetAction | null = null;
    if (isRecordingFlag === true) {
      action = 'start-recording';
    } else if (recordingPath) {
      action = 'stop-recording';
    } else if (screenshotPath) {
      action = 'screenshot';
    }

    if (!action) {
      return null;
    }

    const baseMetadata = mergeMetadata(records);

    switch (action) {
      case 'start-recording': {
        const media: LiveStreamMedia = {
          kind: 'text',
          text: 'Screen recording started.',
          label: streamLabel ?? null,
          metadata: {
            ...baseMetadata,
            assetAction: action,
            isRecording: true,
          },
        };

        return {
          callId,
          title: streamLabel ?? 'Screen Recording',
          status: 'running',
          message: 'Screen recording started.',
          media,
        };
      }

      case 'stop-recording': {
        const src = pickPreferredAssetUri([recordingPath, screenshotPath]);
        if (!src) {
          return null;
        }

        const media: LiveStreamMedia = {
          kind: 'video',
          path: src,
          mimeType: inferMimeType(src, baseMetadata?.mimeType),
          label: streamLabel ?? 'Recording',
          metadata: {
            ...baseMetadata,
            assetAction: action,
            isRecording: false,
            recordingPath: recordingPath ?? null,
            thumbnailPath: thumbnailPath ?? null,
          },
        };

        return {
          callId,
          title: streamLabel ?? 'Screen Recording',
          status: 'ended',
          message: 'Screen recording stopped.',
          media,
        };
      }

      case 'screenshot': {
        const src = pickPreferredAssetUri([screenshotPath, recordingPath]);
        if (!src) {
          return null;
        }

        const media: LiveStreamMedia = {
          kind: 'image',
          path: src,
          mimeType: inferMimeType(src, baseMetadata?.mimeType),
          label: streamLabel ?? 'Screenshot',
          metadata: {
            ...baseMetadata,
            assetAction: action,
          },
        };

        return {
          callId,
          title: streamLabel ?? 'Screenshot',
          status: 'ended',
          message: 'Screenshot captured.',
          media,
        };
      }

      default:
        return null;
    }
  }
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const collectMetadataRecords = (...values: Array<Record<string, unknown> | null>): Record<string, unknown>[] => {
  const records: Record<string, unknown>[] = [];
  values.forEach(value => {
    if (!value) {
      return;
    }
    records.push(value);
    Object.values(value).forEach(inner => {
      const record = asRecord(inner);
      if (record) {
        records.push(record);
      }
    });
  });
  return records;
};

const stringFrom = (record: Record<string, unknown> | null | undefined, key: string): string | undefined => {
  if (!record) {
    return undefined;
  }
  const value = record[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
};

const booleanFrom = (records: Record<string, unknown>[], key: string): boolean | undefined => {
  for (const record of records) {
    const value = record[key];
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      if (value.toLowerCase() === 'true') {
        return true;
      }
      if (value.toLowerCase() === 'false') {
        return false;
      }
    }
  }
  return undefined;
};

const pickString = (records: Record<string, unknown>[], keys: string[]): string | undefined => {
  for (const record of records) {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
    }
  }
  return undefined;
};

const pickPreferredAssetUri = (candidates: Array<string | undefined>): string | null => {
  const flattened = candidates.filter((value): value is string => Boolean(value && value.trim()));
  if (flattened.length === 0) {
    return null;
  }
  const preferred = flattened.find(candidate =>
    candidate.startsWith('/session-assets/') || candidate.startsWith('session-assets://')
  );
  return preferred ?? flattened[0];
};

const mergeMetadata = (records: Record<string, unknown>[]): Record<string, unknown> | null => {
  if (records.length === 0) {
    return null;
  }
  const merged: Record<string, unknown> = {};
  records.forEach(record => {
    Object.entries(record).forEach(([key, value]) => {
      if (merged[key] === undefined && value !== undefined) {
        merged[key] = value;
      }
    });
  });
  return merged;
};

const inferMimeType = (src: string | null, hint?: unknown): string | null => {
  if (typeof hint === 'string' && hint.trim().length > 0) {
    return hint.trim();
  }
  if (!src) {
    return null;
  }
  const lower = src.toLowerCase();
  if (lower.endsWith('.webm')) {
    return 'video/webm';
  }
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) {
    return 'video/mp4';
  }
  if (lower.endsWith('.mov')) {
    return 'video/quicktime';
  }
  if (lower.endsWith('.png')) {
    return 'image/png';
  }
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return 'image/jpeg';
  }
  if (lower.endsWith('.webp')) {
    return 'image/webp';
  }
  return null;
};
