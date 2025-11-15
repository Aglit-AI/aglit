import { injectable } from 'tsyringe';

import type { LiveStreamEvent, LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';

import { sanitizeStreamId } from '../../../utils/stream-snapshot-utils';
import type { LiveStreamChannel, LiveStreamChannelContext } from './live-stream-channel';

type AssetAction = 'screenshot' | 'start-recording' | 'stop-recording' | 'text' | 'diff';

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
  fingerprintToStream: Map<string, string>;
}

const TOOL_COMPLETE_EVENT = 'tool_complete';
const FILE_STREAM_EVENT_TYPE = 'file_stream_update';
const IMAGE_STREAM_EVENT_TYPE = 'image_stream_update';
const VIDEO_STREAM_EVENT_TYPE = 'video_stream_update';

type AssetStreamCategory = 'file' | 'image' | 'video';

const STREAM_EVENT_BY_CATEGORY: Record<AssetStreamCategory, string> = {
  file: FILE_STREAM_EVENT_TYPE,
  image: IMAGE_STREAM_EVENT_TYPE,
  video: VIDEO_STREAM_EVENT_TYPE,
};

const DEFAULT_TITLE_BY_CATEGORY: Record<AssetStreamCategory, string> = {
  file: 'File Update',
  image: 'Screenshot',
  video: 'Recording',
};

/**
 * Tool names that are allowed to trigger asset streams.
 * Only these explicit tools will create asset stream updates.
 */
const ALLOWED_ASSET_STREAM_TOOLS = new Set([
  '1p_terminal_read', // Read file tool (stream previews)
  '1p_terminal_file_write', // Write file tool
  '1p_terminal_file_update', // Update file tool
  '1p_desktop_stop_recording', // Desktop stop recording
  '1p_browser_stop_recording', // Browser stop recording
  '1p_desktop_start_recording', // Desktop start recording (for status updates)
  '1p_browser_start_recording', // Browser start recording
  '1p_app_start_recording', // App start recording
  '1p_app_stop_recording', // App stop recording
  '1p_app_screenshot', // App screenshot
  '1p_app_visual_analysis', // App visual analysis capture
  '1p_browser_visual_analysis', // Browser visual analysis capture
  '1p_browser_snapshot', // Browser snapshot (screenshot equivalent)
  '1p_desktop_visual_analysis', // Desktop screenshot helper
]);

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

    const streamCategory = deriveStreamCategory(asset.media);
    const state = this.getSessionState(context.sessionId);
    let streamId: string;
    let streamIndex: number;

    const fingerprint = deriveAssetFingerprint(asset);

    if (asset.callId && state.callIdToStream.has(asset.callId)) {
      streamId = state.callIdToStream.get(asset.callId)!;
      streamIndex = state.streamIndices.get(streamId)!;
    } else if (fingerprint && state.fingerprintToStream.has(fingerprint)) {
      streamId = state.fingerprintToStream.get(fingerprint)!;
      streamIndex = state.streamIndices.get(streamId)!;
    } else {
      streamIndex = state.nextIndex + 1;
      state.nextIndex = streamIndex;
      const suffix = sanitizeStreamId(`${streamCategory}_${streamIndex}`);
      streamId = `${context.sessionId}:${suffix}`;
      state.streamIndices.set(streamId, streamIndex);
      if (asset.callId) {
        state.callIdToStream.set(asset.callId, streamId);
      }
      if (fingerprint) {
        state.fingerprintToStream.set(fingerprint, streamId);
      }
    }

    const streamName =
      asset.title?.trim().length && asset.title.trim().length > 0
        ? asset.title.trim()
        : `${DEFAULT_TITLE_BY_CATEGORY[streamCategory]} #${streamIndex}`;

    return {
      type: STREAM_EVENT_BY_CATEGORY[streamCategory],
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
        fingerprintToStream: new Map(),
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

    // First check if the tool is in the allowed list
    const toolName = stringFrom(payload, 'toolName');
    if (!toolName) {
      return null;
    }
    const normalizedToolName = toolName.toLowerCase();
    if (!ALLOWED_ASSET_STREAM_TOOLS.has(normalizedToolName)) {
      return null;
    }

    const metadata = asRecord(payload.metadata);
    const resultRecord = asRecord(payload.result);
    const resultMeta = asRecord(resultRecord?._meta);
    const payloadMeta = asRecord((payload as Record<string, unknown>)._meta);
    const rootAssetEvent = asAssetEvent((payload as Record<string, unknown>).assetEvent);
    const records = collectMetadataRecords(metadata, payloadMeta, resultRecord, resultMeta);

    if (records.length === 0 && !rootAssetEvent) {
      return null;
    }

    const disableSnapshot =
      records.length > 0 ? booleanFrom(records, 'disableAssetSnapshot') : undefined;
    if (disableSnapshot === true) {
      return null;
    }

    const callId = stringFrom(metadata, 'callId');
    const streamLabel =
      stringFrom(metadata, 'streamLabel') ||
      stringFrom(metadata, 'label') ||
      stringFrom(resultRecord, 'label') ||
      toolName;

    const explicitAssetEvent = rootAssetEvent ?? findExplicitAssetEvent(records);
    if (explicitAssetEvent) {
      return {
        callId,
        title: explicitAssetEvent.title ?? streamLabel ?? 'Asset Stream',
        status: explicitAssetEvent.status,
        message: explicitAssetEvent.message,
        media: explicitAssetEvent.media,
      };
    }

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

      default:
        return null;
    }
  }
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const collectMetadataRecords = (
  ...values: Array<Record<string, unknown> | null>
): Record<string, unknown>[] => {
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

const stringFrom = (
  record: Record<string, unknown> | null | undefined,
  key: string
): string | undefined => {
  if (!record) {
    return undefined;
  }
  const value = record[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
};

const findExplicitAssetEvent = (records: Record<string, unknown>[]): AssetEvent | null => {
  for (const record of records) {
    if (!record || typeof record !== 'object') {
      continue;
    }
    const explicit = asAssetEvent((record as Record<string, unknown>).assetEvent);
    if (explicit) {
      return explicit;
    }
  }
  return null;
};

const asAssetEvent = (value: unknown): AssetEvent | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const media = asLiveStreamMedia(record.media);
  if (!media) {
    return null;
  }
  const title = stringFrom(record, 'title');
  const message = stringFrom(record, 'message');
  const status = normalizeStatus(record.status);
  return {
    title,
    message,
    status,
    media,
  };
};

const asLiveStreamMedia = (value: unknown): LiveStreamMedia | null => {
  const record = asRecord(value);
  if (!record || typeof record.kind !== 'string') {
    return null;
  }

  if (record.kind === 'text') {
    return {
      kind: 'text',
      text:
        typeof record.text === 'string'
          ? record.text
          : record.text == null
            ? ''
            : String(record.text),
      label: stringFrom(record, 'label') ?? null,
      format: stringFrom(record, 'format'),
      metadata: asRecord(record.metadata),
    };
  }

  if (record.kind === 'image' || record.kind === 'video') {
    return {
      kind: record.kind,
      path: stringFrom(record, 'path') ?? null,
      mimeType: stringFrom(record, 'mimeType') ?? null,
      label: stringFrom(record, 'label') ?? null,
      metadata: asRecord(record.metadata),
    };
  }

  return null;
};

const normalizeStatus = (value: unknown): 'running' | 'ended' | 'error' => {
  if (value === 'running' || value === 'ended' || value === 'error') {
    return value;
  }
  if (typeof value === 'string') {
    const lowered = value.toLowerCase();
    if (lowered === 'running' || lowered === 'ended' || lowered === 'error') {
      return lowered as 'running' | 'ended' | 'error';
    }
  }
  return 'ended';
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
  const preferred = flattened.find(
    candidate =>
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

const deriveAssetFingerprint = (asset: AssetEvent): string | null => {
  if (asset.media.kind === 'text') {
    const metadata = asset.media.metadata;
    if (metadata && typeof metadata === 'object') {
      const filePath =
        typeof (metadata as Record<string, unknown>).filePath === 'string'
          ? ((metadata as Record<string, unknown>).filePath as string)
          : null;
      if (filePath && filePath.trim().length > 0) {
        return `text:${filePath.trim().toLowerCase()}`;
      }
    }
  } else if (asset.media.path) {
    return `${asset.media.kind}:${asset.media.path.trim().toLowerCase()}`;
  }
  return null;
};

const deriveStreamCategory = (media: LiveStreamMedia): AssetStreamCategory => {
  if (media.kind === 'text') {
    return 'file';
  }
  if (media.kind === 'image') {
    return 'image';
  }
  return 'video';
};
