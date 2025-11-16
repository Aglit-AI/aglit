import * as fs from 'fs';
import * as path from 'path';
import { container, inject, injectable } from 'tsyringe';

import type { LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';
import type { StreamInteractionDefinition } from '../../types/stream-interaction-types';
import { sanitizeStreamId } from '../../utils/stream-snapshot-utils';
import { FileStorageManager } from '../core/file-storage-manager';
import type {
  PersistedStreamSnapshot,
  RemoteAccessService,
  StreamSnapshotUpdates,
} from '../remote/remote-access-service';
import { inferVideoMimeTypeFromPath } from '../../streams/replay-snapshot';

interface SnapshotRecordingAsset {
  src: string;
  thumbnail?: string | null;
  updatedAt?: number;
  durationMs?: number;
  turnIndex?: number;
}

export interface SnapshotRecordingInfo {
  current?: SnapshotRecordingAsset | null;
  history?: SnapshotRecordingAsset[];
  pending?: boolean;
}

export interface StreamLayoutState {
  order?: string[];
  minimized?: string[];
  expanded?: string | null;
  updatedAt?: number;
}

interface FileStreamHistoryEntry {
  id: string;
  summary: string;
  operation?: string | null;
  updatedAt: number;
  snapshotText: string;
  snapshotFormat?: string | null;
  diffText?: string | null;
  diffFormat?: string | null;
  metadata?: Record<string, unknown> | null;
}

const MAX_FILE_HISTORY_ENTRIES = 50;

const normalizeRecordingAsset = (
  asset?: SnapshotRecordingAsset | null
): SnapshotRecordingAsset | null => {
  if (!asset || typeof asset.src !== 'string' || asset.src.trim().length === 0) {
    return null;
  }
  return {
    src: asset.src.trim(),
    thumbnail: asset.thumbnail ?? null,
    updatedAt: asset.updatedAt,
    durationMs: asset.durationMs,
    turnIndex:
      typeof asset.turnIndex === 'number' && Number.isFinite(asset.turnIndex)
        ? asset.turnIndex
        : undefined,
  };
};

const dedupeRecordingAssets = (
  assets: Array<SnapshotRecordingAsset | null | undefined>
): SnapshotRecordingAsset[] => {
  const seen = new Set<string>();
  const results: SnapshotRecordingAsset[] = [];
  for (const asset of assets) {
    const normalized = normalizeRecordingAsset(asset ?? null);
    if (!normalized) {
      continue;
    }
    const key = normalized.src;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    results.push(normalized);
  }
  return results;
};

const convertMetadataHistory = (value: unknown): SnapshotRecordingAsset[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return dedupeRecordingAssets(
    value.map(item => {
      if (!item || typeof item !== 'object') {
        return null;
      }
      const record = item as Record<string, unknown>;
      const pathValue =
        typeof record.recordingPath === 'string'
          ? (record.recordingPath as string)
          : typeof record.src === 'string'
            ? (record.src as string)
            : null;
      if (!pathValue) {
        return null;
      }
      const asset: SnapshotRecordingAsset = {
        src: pathValue,
        thumbnail:
          typeof record.thumbnailPath === 'string'
            ? (record.thumbnailPath as string)
            : typeof record.thumbnail === 'string'
              ? (record.thumbnail as string)
              : null,
        updatedAt: typeof record.updatedAt === 'number' ? (record.updatedAt as number) : undefined,
      };
      if (typeof record.durationMs === 'number') {
        asset.durationMs = record.durationMs as number;
      } else if (typeof record.durationSeconds === 'number') {
        asset.durationMs = (record.durationSeconds as number) * 1000;
      }
      if (typeof record.turnIndex === 'number' && Number.isFinite(record.turnIndex)) {
        asset.turnIndex = record.turnIndex as number;
      }
      return asset;
    })
  );
};

const normalizeTerminalStreamKey = (value: string): string => {
  if (!value || typeof value !== 'string') {
    return 'terminal';
  }
  const sanitized = sanitizeStreamId(value.trim());
  return sanitized || 'terminal';
};

const sanitizeLayoutIdList = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const results: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    if (!entry.trim()) {
      continue;
    }
    const trimmed = entry.trim();
    const normalized = normalizeTerminalStreamKey(trimmed);
    if (!normalized) {
      continue;
    }
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    results.push(normalized);
  }
  return results;
};

const sanitizeLayoutStateRecord = (value: unknown): StreamLayoutState | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const order = sanitizeLayoutIdList(record.order);
  const minimized = sanitizeLayoutIdList(record.minimized);
  const expandedRaw = typeof record.expanded === 'string' ? record.expanded.trim() : '';
  const expandedNormalized = expandedRaw ? normalizeTerminalStreamKey(expandedRaw) : '';
  const expanded = expandedNormalized.length > 0 ? expandedNormalized : null;
  const updatedAt =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : Date.now();
  return {
    order: order.length > 0 ? order : undefined,
    minimized: minimized.length > 0 ? minimized : undefined,
    expanded,
    updatedAt,
  };
};

const normalizeSnapshotRecordingInfo = (
  info: SnapshotRecordingInfo | null | undefined
): SnapshotRecordingInfo | null => {
  if (!info) {
    return null;
  }
  const current = normalizeRecordingAsset(info.current ?? null);
  const history = dedupeRecordingAssets(info.history ?? []).filter(
    asset => !current || asset.src !== current.src
  );
  const pending = info.pending ? true : undefined;
  if (!current && history.length === 0 && pending === undefined) {
    return null;
  }
  return {
    current,
    history: history.length > 0 ? history : undefined,
    pending,
  };
};

interface PersistFrameResult {
  path: string;
  mimeType: string;
  localPath: string;
}

const ALLOWED_STREAM_TYPES = new Set([
  'browser',
  'app',
  'desktop',
  'terminal',
  'image_annotation',
  'file',
  'image',
  'video',
]);

@injectable()
export class StreamStateRepository {
  // Increased from 20KB to 10MB to preserve complete terminal history
  // Terminal sessions can have extensive output that should be preserved for replay
  private static readonly MAX_LIVE_STREAM_TEXT_LENGTH = 10000000; // 10MB
  private static readonly fileWriteQueues = new Map<string, Promise<void>>();
  private static readonly STATE_WRITE_DEBOUNCE_MS = 750;
  private static readonly REMOTE_SNAPSHOT_MIN_INTERVAL_MS = 1500;

  // Removed in-memory state cache - always read from disk to prevent stale cache issues
  private readonly pendingStateWrites = new Map<
    string,
    { timer: NodeJS.Timeout; state: Record<string, any> }
  >();
  private readonly remoteSnapshotSyncCache = new Map<
    string,
    {
      lastSentAt: number;
      lastHash: string | null;
    }
  >();

  // Track frame numbers for continuous browser frame persistence
  private readonly browserFrameCounters = new Map<string, number>();
  private readonly lastFramePersistTime = new Map<string, number>();
  private static readonly FRAME_PERSIST_THROTTLE_MS = 500; // Throttle to max 2 frames per second

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  private normalizeStreamIdentifier(streamId: string, streamType?: string): string {
    if (!streamId || typeof streamId !== 'string') {
      return streamId;
    }
    if (streamType === 'terminal') {
      return normalizeTerminalStreamKey(streamId);
    }
    return streamId;
  }

  loadState(agent: string, session: string): Record<string, any> {
    // Always read fresh from disk - no caching
    return this.readStateFromDisk(agent, session);
  }

  private readStateFromDisk(agent: string, session: string): Record<string, any> {
    const { statePath } = this.getStatePaths(agent, session);
    if (!fs.existsSync(statePath)) {
      return {};
    }

    try {
      const raw = fs.readFileSync(statePath, 'utf-8');
      const parsed = raw.trim() ? (JSON.parse(raw) as Record<string, any>) : {};
      const normalized = this.normalizeLegacyTerminalStateKeys(parsed);
      return this.cleanupLegacyRecordingMetadata(normalized);
    } catch (error) {
      console.warn(
        `⚠️ [StreamStateRepository] Failed to read live stream state for ${agent}/${session}:`,
        error
      );
      return {};
    }
  }

  private normalizeLegacyTerminalStateKeys(state: Record<string, any>): Record<string, any> {
    if (!state || typeof state !== 'object') {
      return {};
    }

    const entries = Object.entries(state);
    for (const [key, entry] of entries) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const streamType =
        typeof (entry as Record<string, unknown>).streamType === 'string'
          ? ((entry as Record<string, unknown>).streamType as string)
          : undefined;
      if (streamType !== 'terminal') {
        continue;
      }
      const normalizedKey = this.normalizeStreamIdentifier(key, 'terminal');
      if (!normalizedKey || normalizedKey === key) {
        (entry as Record<string, unknown>).streamId = normalizedKey ?? key;
        continue;
      }
      if (!state[normalizedKey]) {
        state[normalizedKey] = {
          ...(entry as Record<string, unknown>),
          streamId: normalizedKey,
        };
      }
      delete state[key];
    }

    return state;
  }

  private cleanupLegacyRecordingMetadata(state: Record<string, any>): Record<string, any> {
    const entries = Object.entries(state);
    for (const [, entry] of entries) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      const media =
        entry.media && typeof entry.media === 'object'
          ? (entry.media as Record<string, any>)
          : null;
      const metadata =
        media && typeof media.metadata === 'object'
          ? ((media.metadata as Record<string, unknown>) ?? null)
          : null;
      const recording =
        entry.recording && typeof entry.recording === 'object'
          ? (entry.recording as Record<string, any>)
          : null;

      const recordingSrc =
        recording &&
        recording.current &&
        typeof recording.current === 'object' &&
        typeof recording.current.src === 'string'
          ? recording.current.src.trim()
          : '';

      const hasRecordingSrc = recordingSrc.length > 0;

      if (recording && recording.pending === true) {
        delete entry.recording;
      } else if (recording && !hasRecordingSrc) {
        const history = Array.isArray(recording.history) ? recording.history : [];
        const hasHistory = history.some(
          item => item && typeof item === 'object' && typeof item.src === 'string'
        );
        if (!hasHistory) {
          delete entry.recording;
        }
      }

      if (metadata && metadata.recordingPending === true) {
        delete metadata.recordingPending;
      }
      if (metadata && !hasRecordingSrc) {
        if ('recordingPath' in metadata) {
          delete metadata.recordingPath;
        }
        if ('thumbnailPath' in metadata) {
          delete metadata.thumbnailPath;
        }
      }

      if (metadata && Object.keys(metadata).length === 0) {
        if (media) {
          delete media.metadata;
        }
      }

      if (
        media &&
        media.kind === 'video' &&
        (!hasRecordingSrc ||
          typeof media.path !== 'string' ||
          media.path.trim().length === 0 ||
          (entry.recording === undefined && metadata === undefined))
      ) {
        entry.media = {
          kind: 'text',
          label: typeof media.label === 'string' ? media.label : 'Live Stream',
          text: 'Stream ended.',
          format: 'plain',
          metadata: media.metadata,
        };
      }
    }
    return state;
  }

  persistLiveStreamSnapshot(
    agent: string,
    session: string,
    streamId: string,
    update: {
      streamType?:
        | 'browser'
        | 'app'
        | 'desktop'
        | 'terminal'
        | 'image_annotation'
        | 'file'
        | 'image'
        | 'video'
        | 'other';
      title?: string;
      status?: 'running' | 'ended' | 'error';
      updatedAt?: number;
      recordingPath?: string;
      thumbnailPath?: string;
      media?: LiveStreamMedia;
      type?: string;
      interaction?: StreamInteractionDefinition | null;
      recording?: SnapshotRecordingInfo | null;
      url?: string;
    }
  ): void {
    try {
      // Read current state from disk (no caching)
      const state = this.readStateFromDisk(agent, session);
      const candidateExisting = state[streamId];
      const incomingStreamType =
        update.streamType ?? candidateExisting?.streamType ?? update.type ?? 'other';

      const normalizedStreamId = this.normalizeStreamIdentifier(streamId, incomingStreamType);
      if (!normalizedStreamId) {
        console.warn(
          `⚠️ [StreamStateRepository] Missing stream identifier for ${agent}/${session}/${streamId}`
        );
        return;
      }

      if (normalizedStreamId !== streamId && state[streamId]) {
        if (!state[normalizedStreamId]) {
          state[normalizedStreamId] = { ...state[streamId], streamId: normalizedStreamId };
        }
        delete state[streamId];
      }

      const existing = state[normalizedStreamId] || {};
      const existingMedia =
        existing.media && typeof existing.media === 'object'
          ? (existing.media as Record<string, any>)
          : null;
      const existingMediaKind =
        existingMedia && typeof existingMedia.kind === 'string'
          ? (existingMedia.kind as string)
          : undefined;
      const existingStatusRaw =
        typeof existing.status === 'string' && existing.status.length > 0
          ? (existing.status as string)
          : null;
      const existingStatusNormalized: 'running' | 'ended' | 'error' =
        existingStatusRaw === 'ended'
          ? 'ended'
          : existingStatusRaw === 'error'
            ? 'error'
            : 'running';
      const existingFinalized =
        existingStatusNormalized === 'ended' || existingStatusNormalized === 'error';
      const finalizedWithVideo = existingFinalized && existingMediaKind === 'video';
      if (!ALLOWED_STREAM_TYPES.has(incomingStreamType)) {
        console.warn(
          `⚠️ [StreamStateRepository] Ignoring unsupported stream type "${incomingStreamType}" for ${agent}/${session}/${streamId}`
        );
        return;
      }

      // Extract recordingPath from media.path if not explicitly provided
      let recordingPath = update.recordingPath ?? existing.recordingPath ?? null;
      if (
        !recordingPath &&
        update.media &&
        (update.media.kind === 'image' || update.media.kind === 'video')
      ) {
        recordingPath = update.media.path ?? null;
      }
      let thumbnailPath = update.thumbnailPath ?? existing.thumbnailPath ?? null;
      if (finalizedWithVideo) {
        recordingPath = existing.recordingPath ?? recordingPath;
        thumbnailPath = existing.thumbnailPath ?? thumbnailPath;
      }

      let nextMedia: LiveStreamMedia | undefined =
        update.media ?? (existing.media as LiveStreamMedia | undefined);
      const incomingMediaKind = update.media?.kind;

      if (finalizedWithVideo && incomingMediaKind && incomingMediaKind !== 'video') {
        console.log(
          `⏭️  [StreamStateRepository] Preserving finalized video snapshot for ${agent}/${session}/${streamId}; ignoring ${incomingMediaKind} media update`
        );
        nextMedia = existing.media as LiveStreamMedia | undefined;
      }

      const normalizeStatusValue = (value?: string | null): 'running' | 'ended' | 'error' => {
        if (!value) {
          return 'running';
        }
        if (value === 'ended' || value === 'error') {
          return value;
        }
        if (value === 'running') {
          return 'running';
        }
        return 'running';
      };

      const incomingStatus = normalizeStatusValue(
        typeof update.status === 'string' ? (update.status as string) : null
      );
      const fallbackStatus =
        existingStatusRaw &&
        (existingStatusRaw === 'running' ||
          existingStatusRaw === 'ended' ||
          existingStatusRaw === 'error')
          ? (existingStatusRaw as 'running' | 'ended' | 'error')
          : 'running';
      const desiredStatus =
        typeof update.status === 'string' && update.status.length > 0
          ? incomingStatus
          : fallbackStatus;
      const resolvedStatus =
        existingFinalized && desiredStatus === 'running' ? existingStatusNormalized : desiredStatus;

      const next: {
        streamId: string;
        streamType: string;
        title: string;
        status: string;
        updatedAt: number;
        recordingPath: string | null;
        thumbnailPath: string | null;
        media: LiveStreamMedia | undefined;
        interaction: StreamInteractionDefinition | null;
        recording: SnapshotRecordingInfo | null;
        fileHistory?: FileStreamHistoryEntry[];
        url?: string;
      } = {
        streamId: normalizedStreamId,
        streamType: incomingStreamType,
        title: update.title ?? existing.title ?? 'Live Stream',
        status:
          finalizedWithVideo && (resolvedStatus === 'running' || resolvedStatus === undefined)
            ? 'ended'
            : resolvedStatus,
        updatedAt: update.updatedAt ?? Date.now(),
        recordingPath,
        thumbnailPath,
        media: nextMedia,
        interaction:
          update.interaction !== undefined
            ? (update.interaction ?? null)
            : ((existing.interaction as StreamInteractionDefinition | null | undefined) ?? null),
        recording: existing.recording ?? null,
        fileHistory: (() => {
          const normalizedHistory = normalizeFileHistoryEntries(existing.fileHistory);
          return normalizedHistory.length > 0 ? normalizedHistory : undefined;
        })(),
        ...(update.url ? { url: update.url } : {}),
      };

      if (
        update.media &&
        update.media.kind === 'text' &&
        existing.media &&
        existing.media.kind === 'text'
      ) {
        const existingText =
          typeof existing.media.text === 'string' ? (existing.media.text as string) : '';
        const incomingText =
          typeof update.media.text === 'string' ? (update.media.text as string) : '';

        const existingMetadata =
          (existing.media.metadata && typeof existing.media.metadata === 'object'
            ? (existing.media.metadata as Record<string, unknown>)
            : {}) ?? {};
        const incomingMetadata =
          (update.media.metadata && typeof update.media.metadata === 'object'
            ? (update.media.metadata as Record<string, unknown>)
            : {}) ?? {};

        const isTerminalStream =
          existingMetadata.isTerminalStream === true ||
          incomingMetadata.isTerminalStream === true ||
          (typeof existingMetadata.streamSubtype === 'string' &&
            existingMetadata.streamSubtype.toLowerCase().includes('terminal')) ||
          (typeof incomingMetadata.streamSubtype === 'string' &&
            incomingMetadata.streamSubtype.toLowerCase().includes('terminal'));

        const combinedText = isTerminalStream
          ? `${existingText}${incomingText}`
          : [existingText, incomingText].filter(text => text.length > 0).join('\n');

        const trimmedText =
          combinedText.length > StreamStateRepository.MAX_LIVE_STREAM_TEXT_LENGTH
            ? combinedText.slice(-StreamStateRepository.MAX_LIVE_STREAM_TEXT_LENGTH)
            : combinedText;
        const mergedMetadata = {
          ...existingMetadata,
          ...incomingMetadata,
        };

        console.log(`🔍 [StreamStateRepository] Merging terminal metadata for ${streamId}:`, {
          hasExistingBacklog: Boolean(existingMetadata.terminalBacklogPath),
          hasIncomingBacklog: Boolean(incomingMetadata.terminalBacklogPath),
          hasMergedBacklog: Boolean(mergedMetadata.terminalBacklogPath),
          mergedBacklogPath: mergedMetadata.terminalBacklogPath,
        });

        next.media = {
          kind: 'text',
          text: trimmedText,
          label: update.media.label ?? existing.media.label ?? null,
          format:
            (update.media.kind === 'text' ? update.media.format : undefined) ??
            (existing.media.kind === 'text' ? existing.media.format : undefined) ??
            'plain',
          metadata: mergedMetadata,
        };
      }

      if (!next.media) {
        return;
      }

      if (
        next.media &&
        next.media.kind === 'text' &&
        typeof next.media.text === 'string' &&
        next.media.text.length > StreamStateRepository.MAX_LIVE_STREAM_TEXT_LENGTH
      ) {
        next.media = {
          ...next.media,
          text: next.media.text.slice(-StreamStateRepository.MAX_LIVE_STREAM_TEXT_LENGTH),
        };
      }

      const existingRecordingInfo =
        (existing.recording as SnapshotRecordingInfo | undefined) ?? null;

      // Preserve action-related metadata from existing state
      const existingMetadata =
        existingMedia &&
        typeof existingMedia.metadata === 'object' &&
        existingMedia.metadata !== null
          ? (existingMedia.metadata as Record<string, unknown>)
          : {};

      const incomingMetadata =
        next.media &&
        typeof (next.media as any).metadata === 'object' &&
        (next.media as any).metadata !== null
          ? ((next.media as { metadata?: Record<string, unknown> | null }).metadata as Record<
              string,
              unknown
            >)
          : {};

      // Preserve action history and related fields from existing state if not in incoming update
      const preservedActionFields: Record<string, unknown> = {};
      if (existingMetadata.actionHistory && !incomingMetadata.actionHistory) {
        preservedActionFields.actionHistory = existingMetadata.actionHistory;
      }
      if (existingMetadata.lastAction && !incomingMetadata.lastAction) {
        preservedActionFields.lastAction = existingMetadata.lastAction;
      }
      if (existingMetadata.statusMessage && !incomingMetadata.statusMessage) {
        preservedActionFields.statusMessage = existingMetadata.statusMessage;
      }

      const mediaMetadataRecord = {
        ...existingMetadata, // Start with existing metadata as base
        ...incomingMetadata, // Override with incoming metadata
        ...preservedActionFields, // Ensure action fields are preserved if not in incoming
      };

      // Debug: Log action history preservation
      if (mediaMetadataRecord.actionHistory) {
        console.log(
          `🔍 [StreamStateRepository] mediaMetadataRecord has actionHistory:`,
          `${Array.isArray(mediaMetadataRecord.actionHistory) ? mediaMetadataRecord.actionHistory.length : 'not an array'} entries`
        );
      }

      if (
        typeof mediaMetadataRecord.recordingPath === 'string' &&
        mediaMetadataRecord.recordingPath.trim().length > 0
      ) {
        recordingPath = mediaMetadataRecord.recordingPath.trim();
      }
      if (
        typeof mediaMetadataRecord.thumbnailPath === 'string' &&
        mediaMetadataRecord.thumbnailPath.trim().length > 0
      ) {
        thumbnailPath = mediaMetadataRecord.thumbnailPath.trim();
      }

      const metadataHistoryAssets = convertMetadataHistory(mediaMetadataRecord.recordingHistory);
      const incomingRecording = update.recording ?? null;

      if (next.streamType === 'file' && next.media?.kind === 'text') {
        const historyEntry = buildFileHistoryEntryFromMetadata(
          mediaMetadataRecord,
          next.media.text ?? '',
          typeof next.media.format === 'string' ? next.media.format : undefined,
          next.updatedAt,
          normalizedStreamId,
          next.title
        );
        if (historyEntry) {
          next.fileHistory = appendFileHistoryEntry(next.fileHistory, historyEntry);
        }
      }

      const durationFromMetadata =
        typeof mediaMetadataRecord.recordingDurationMs === 'number'
          ? (mediaMetadataRecord.recordingDurationMs as number)
          : typeof mediaMetadataRecord.durationMs === 'number'
            ? (mediaMetadataRecord.durationMs as number)
            : typeof mediaMetadataRecord.durationSeconds === 'number'
              ? (mediaMetadataRecord.durationSeconds as number) * 1000
              : undefined;

      const fallbackRecordingAsset = normalizeRecordingAsset(
        recordingPath
          ? {
              src: recordingPath,
              thumbnail: thumbnailPath ?? undefined,
              updatedAt: next.updatedAt,
              durationMs: durationFromMetadata,
            }
          : null
      );

      const normalizedCurrentRecording =
        normalizeRecordingAsset(incomingRecording?.current ?? null) ??
        fallbackRecordingAsset ??
        normalizeRecordingAsset(existingRecordingInfo?.current ?? null) ??
        (metadataHistoryAssets.length > 0 ? metadataHistoryAssets[0] : null);

      const combinedHistory = dedupeRecordingAssets([
        ...(incomingRecording?.history ?? []),
        ...metadataHistoryAssets,
        ...(existingRecordingInfo?.history ?? []),
      ]).filter(
        asset => !normalizedCurrentRecording || asset.src !== normalizedCurrentRecording.src
      );

      const normalizedRecordingInfo: SnapshotRecordingInfo | null = normalizeSnapshotRecordingInfo(
        normalizedCurrentRecording || combinedHistory.length > 0
          ? {
              current: normalizedCurrentRecording ?? null,
              history: combinedHistory.length > 0 ? combinedHistory : undefined,
            }
          : (existingRecordingInfo ?? null)
      );

      if (normalizedRecordingInfo) {
        next.recording = normalizedRecordingInfo;
      } else {
        next.recording = null;
      }

      const sanitizedStreamIdValue = sanitizeStreamId(normalizedStreamId);

      if (normalizedRecordingInfo?.current?.src) {
        mediaMetadataRecord.recordingPath = normalizedRecordingInfo.current.src;
        if (normalizedRecordingInfo.current.thumbnail) {
          mediaMetadataRecord.thumbnailPath = normalizedRecordingInfo.current.thumbnail;
        }
        mediaMetadataRecord.recordingUpdatedAt =
          normalizedRecordingInfo.current.updatedAt ?? next.updatedAt;
        mediaMetadataRecord.streamId = normalizedStreamId;
        if (sanitizedStreamIdValue) {
          mediaMetadataRecord.streamSanitizedId = sanitizedStreamIdValue;
        } else {
          delete mediaMetadataRecord.streamSanitizedId;
        }
        if (
          typeof normalizedRecordingInfo.current.durationMs === 'number' &&
          Number.isFinite(normalizedRecordingInfo.current.durationMs)
        ) {
          mediaMetadataRecord.recordingDurationMs = normalizedRecordingInfo.current.durationMs;
        } else {
          delete mediaMetadataRecord.recordingDurationMs;
        }
        if (
          typeof normalizedRecordingInfo.current.turnIndex === 'number' &&
          Number.isFinite(normalizedRecordingInfo.current.turnIndex)
        ) {
          mediaMetadataRecord.turnIndex = normalizedRecordingInfo.current.turnIndex;
        } else {
          delete mediaMetadataRecord.turnIndex;
        }
      } else {
        delete mediaMetadataRecord.recordingPath;
        delete mediaMetadataRecord.thumbnailPath;
        delete mediaMetadataRecord.recordingDurationMs;
        delete mediaMetadataRecord.recordingUpdatedAt;
        delete mediaMetadataRecord.streamId;
        delete mediaMetadataRecord.streamSanitizedId;
        delete mediaMetadataRecord.turnIndex;
      }

      if (normalizedRecordingInfo?.history && normalizedRecordingInfo.history.length > 0) {
        const sharedRecordingMetadata: Record<string, unknown> = {};

        for (const [key, value] of Object.entries(mediaMetadataRecord)) {
          if (typeof value === 'string') {
            const trimmed = value.trim();
            if (trimmed.length > 0) {
              sharedRecordingMetadata[key] = trimmed;
            }
          } else if (typeof value === 'number' && Number.isFinite(value)) {
            sharedRecordingMetadata[key] = value;
          }
        }

        if (
          sharedRecordingMetadata.streamKind === undefined &&
          typeof next.streamType === 'string'
        ) {
          sharedRecordingMetadata.streamKind = next.streamType;
        }

        if (
          sharedRecordingMetadata.streamLabel === undefined &&
          typeof next.title === 'string' &&
          next.title.trim().length > 0
        ) {
          sharedRecordingMetadata.streamLabel = next.title;
        }

        sharedRecordingMetadata.streamId = normalizedStreamId;
        if (sanitizedStreamIdValue) {
          sharedRecordingMetadata.streamSanitizedId = sanitizedStreamIdValue;
        }

        mediaMetadataRecord.recordingHistory = normalizedRecordingInfo.history.map(asset => ({
          recordingPath: asset.src,
          thumbnailPath: asset.thumbnail ?? null,
          updatedAt: asset.updatedAt ?? next.updatedAt,
          durationMs: asset.durationMs,
          ...sharedRecordingMetadata,
        }));
      } else {
        delete mediaMetadataRecord.recordingHistory;
      }

      // Debug: Log final metadata before assignment
      if (mediaMetadataRecord.actionHistory) {
        console.log(
          `✅ [StreamStateRepository] Final mediaMetadataRecord DOES have actionHistory (${
            Array.isArray(mediaMetadataRecord.actionHistory)
              ? mediaMetadataRecord.actionHistory.length
              : 'not an array'
          } entries)`
        );
      } else if ((next.media as any)?.metadata?.actionHistory) {
        console.log(
          `⚠️ [StreamStateRepository] Incoming metadata had actionHistory but mediaMetadataRecord does NOT!`
        );
      }

      next.media = {
        ...next.media,
        metadata:
          Object.keys(mediaMetadataRecord).length > 0
            ? mediaMetadataRecord
            : (next.media.metadata ?? null),
      };
      next.recordingPath = recordingPath;
      next.thumbnailPath = thumbnailPath;

      state[normalizedStreamId] = next;
      const shouldFlushImmediately = next.status !== 'running';
      this.scheduleStateWrite(agent, session, state, shouldFlushImmediately);

      this.syncSnapshotWithRemote(agent, session, normalizedStreamId, next);
    } catch (error) {
      console.warn(
        `⚠️ [StreamStateRepository] Failed to update live stream snapshot for ${agent}/${session}/${streamId}:`,
        error
      );
    }
  }

  private scheduleStateWrite(
    agent: string,
    session: string,
    state: Record<string, any>,
    flushImmediately: boolean
  ): void {
    const cacheKey = this.cacheKey(agent, session);

    const existingPending = this.pendingStateWrites.get(cacheKey);
    if (existingPending) {
      clearTimeout(existingPending.timer);
      this.pendingStateWrites.delete(cacheKey);
    }

    const flush = () => {
      this.pendingStateWrites.delete(cacheKey);
      this.writeStateToDisk(agent, session, state);
    };

    if (flushImmediately) {
      // Flush synchronously for immediate writes (during finalization)
      flush();
      return;
    }

    const timer = setTimeout(flush, StreamStateRepository.STATE_WRITE_DEBOUNCE_MS);
    this.pendingStateWrites.set(cacheKey, { timer, state });
  }

  private writeStateToDisk(agent: string, session: string, state: Record<string, any>): void {
    const { statePath } = this.getStatePaths(agent, session);
    StreamStateRepository.enqueueFileWrite(
      `state:${statePath}`,
      async () => {
        const tmpPath = `${statePath}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
        const serialized = JSON.stringify(state, null, 2);
        await fs.promises.writeFile(tmpPath, serialized, 'utf-8');
        await fs.promises.rename(tmpPath, statePath);
      },
      error => {
        console.warn(
          `⚠️ [StreamStateRepository] Failed to persist live stream state for ${agent}/${session}:`,
          error
        );
      }
    );
  }

  convertToPersistedSnapshot(
    sessionId: string,
    streamId: string,
    snapshot: {
      streamType: string;
      title?: string;
      status: string;
      updatedAt: number;
      media?: LiveStreamMedia;
      interaction?: StreamInteractionDefinition | null;
      recording?: SnapshotRecordingInfo | null;
      fileHistory?: FileStreamHistoryEntry[];
    }
  ): PersistedStreamSnapshot | null {
    if (!snapshot.media) {
      return null;
    }

    const normalizedRecording = normalizeSnapshotRecordingInfo(snapshot.recording ?? null);

    const base: PersistedStreamSnapshot = {
      kind: snapshot.media.kind,
      label: snapshot.media.label ?? snapshot.title ?? null,
      metadata:
        snapshot.media.metadata && typeof snapshot.media.metadata === 'object'
          ? { ...snapshot.media.metadata }
          : null,
      updatedAt: snapshot.updatedAt,
      streamId,
      sessionId,
      interaction: snapshot.interaction ?? null,
      recording: normalizedRecording ?? undefined,
    };
    if (Array.isArray(snapshot.fileHistory) && snapshot.fileHistory.length > 0) {
      base.fileHistory = snapshot.fileHistory.slice(0, MAX_FILE_HISTORY_ENTRIES);
    }

    if (snapshot.media.kind === 'text') {
      const textMedia = snapshot.media; // Type narrowing
      return {
        ...base,
        kind: 'text',
        text: textMedia.text,
        format:
          typeof textMedia.format === 'string'
            ? (textMedia.format as PersistedStreamSnapshot['format'])
            : undefined,
      };
    }

    const mediaPath = snapshot.media.path?.trim();
    if (!mediaPath) {
      return null;
    }

    return {
      ...base,
      kind: snapshot.media.kind,
      path: mediaPath,
      mimeType: snapshot.media.mimeType ?? null,
    };
  }

  persistFrameAsset(
    agent: string,
    session: string,
    streamId: string,
    format: string | undefined,
    base64Data: string
  ): PersistFrameResult | null {
    try {
      if (!base64Data || typeof base64Data !== 'string') {
        return null;
      }
      const extension = this.formatToExtension(format);
      const mimeType = this.formatToMimeType(format);
      const sanitized = sanitizeStreamId(streamId);
      const { baseDir } = this.getStatePaths(agent, session);
      const streamDir = path.join(baseDir, sanitized);
      const framesDir = path.join(streamDir, 'frames');

      // Use index-based frame naming for FFmpeg compatibility
      const frameIndex = this.computeNextFrameIndex(framesDir, extension);
      const frameFileName = `frame-${String(frameIndex).padStart(6, '0')}.${extension}`;
      const assetPath = path.join(framesDir, frameFileName);
      const latestPath = path.join(streamDir, `latest.${extension}`);
      const timestamp = Date.now();

      StreamStateRepository.enqueueFileWrite(
        `frame:${assetPath}`,
        async () => {
          await fs.promises.mkdir(path.dirname(assetPath), { recursive: true });
          const buffer = Buffer.from(base64Data, 'base64');
          await fs.promises.writeFile(assetPath, buffer);
          await fs.promises.mkdir(path.dirname(latestPath), { recursive: true });
          await fs.promises.writeFile(latestPath, buffer);
          // Store timestamp metadata
          await this.storeFrameTimestamp(framesDir, frameIndex, timestamp);
          await this.pruneFrameDirectory(framesDir, extension);
        },
        error => {
          console.warn(
            `⚠️ [StreamStateRepository] Failed to persist live stream frame for ${agent}/${session}/${streamId}:`,
            error
          );
        }
      );
      const sessionUri = `aglit-session://agents/${agent}/sessions/${session}/live-streams/${sanitized}/frames/${frameFileName}`;
      return { path: sessionUri, mimeType, localPath: assetPath };
    } catch (error) {
      console.warn(
        `⚠️ [StreamStateRepository] Failed to persist live stream frame for ${agent}/${session}/${streamId}:`,
        error
      );
      return null;
    }
  }

  private computeNextFrameIndex(framesDir: string, extension: string): number {
    try {
      const entries = fs.readdirSync(framesDir, { withFileTypes: true });
      const matching = entries
        .filter(
          entry =>
            entry.isFile() &&
            entry.name.startsWith('frame-') &&
            entry.name.endsWith(`.${extension}`)
        )
        .map(entry => entry.name)
        .sort();
      if (matching.length === 0) {
        return 0;
      }
      const last = matching[matching.length - 1];
      const match = last.match(/frame-(\d+)\.[^.]+$/);
      if (match && match[1]) {
        return Number.parseInt(match[1], 10) + 1;
      }
      return matching.length;
    } catch {
      return 0;
    }
  }

  private async pruneFrameDirectory(
    _framesDir: string,
    _extension: string,
    _maxFrames = 600
  ): Promise<void> {
    // Frame retention: keep all captured frames for downstream video generation and auditing.
    return;
  }

  /**
   * Store timestamp metadata for a frame
   */
  private async storeFrameTimestamp(
    framesDir: string,
    frameIndex: number,
    timestamp: number
  ): Promise<void> {
    try {
      const metadataPath = path.join(framesDir, 'metadata.json');
      let metadata: Record<string, number> = {};

      // Read existing metadata if it exists
      if (fs.existsSync(metadataPath)) {
        try {
          const content = await fs.promises.readFile(metadataPath, 'utf-8');
          metadata = JSON.parse(content);
        } catch {
          // If parse fails, start fresh
        }
      }

      // Add new frame timestamp
      metadata[String(frameIndex)] = timestamp;

      // Write back
      await fs.promises.writeFile(metadataPath, JSON.stringify(metadata, null, 2));
    } catch (error) {
      console.warn(`⚠️ [StreamStateRepository] Failed to store frame timestamp:`, error);
    }
  }

  /**
   * Get all frame timestamps from metadata
   */
  private getFrameTimestamps(framesDir: string): Record<string, number> {
    try {
      const metadataPath = path.join(framesDir, 'metadata.json');
      if (!fs.existsSync(metadataPath)) {
        return {};
      }
      const content = fs.readFileSync(metadataPath, 'utf-8');
      return JSON.parse(content);
    } catch {
      return {};
    }
  }

  /**
   * Wait for all pending frame writes for a specific stream to complete
   */
  async waitForPendingFrameWrites(agent: string, session: string, streamId: string): Promise<void> {
    const sanitized = sanitizeStreamId(streamId);
    const { baseDir } = this.getStatePaths(agent, session);
    const framesDir = path.join(baseDir, sanitized, 'frames');

    // Find all pending frame write promises for this stream
    const pendingPromises: Promise<unknown>[] = [];
    for (const [key, promise] of StreamStateRepository.fileWriteQueues.entries()) {
      if (key.startsWith(`frame:${framesDir}`)) {
        pendingPromises.push(promise);
      }
    }

    if (pendingPromises.length === 0) {
      return;
    }

    console.log(
      `⏳ [StreamStateRepository] Waiting for ${pendingPromises.length} pending frame writes for ${streamId}...`
    );

    // Wait for all pending writes to complete
    await Promise.all(pendingPromises.map(p => p.catch(() => undefined)));
    console.log(`✅ [StreamStateRepository] All frame writes completed for ${streamId}`);
  }

  /**
   * Collect metadata for all persisted frames of a stream
   */
  collectFrameMetadata(
    agent: string,
    session: string,
    streamId: string
  ): Array<{ path: string; localPath: string; index: number; timestamp: number }> {
    try {
      const sanitized = sanitizeStreamId(streamId);
      const { baseDir } = this.getStatePaths(agent, session);
      const framesDir = path.join(baseDir, sanitized, 'frames');

      if (!fs.existsSync(framesDir)) {
        return [];
      }

      // Load timestamp metadata
      const timestampMetadata = this.getFrameTimestamps(framesDir);

      const entries = fs.readdirSync(framesDir, { withFileTypes: true });
      const frames = entries
        .filter(entry => entry.isFile() && entry.name.startsWith('frame-'))
        .map(entry => {
          const match = entry.name.match(/frame-(\d+)\./);
          const index = match ? Number.parseInt(match[1], 10) : -1;
          const localPath = path.join(framesDir, entry.name);
          const sessionUri = `aglit-session://agents/${agent}/sessions/${session}/live-streams/${sanitized}/frames/${entry.name}`;

          // Get timestamp from metadata, fallback to file modification time
          let timestamp = timestampMetadata[String(index)];
          if (!timestamp) {
            try {
              const stats = fs.statSync(localPath);
              timestamp = stats.mtimeMs;
            } catch {
              // Fallback to current time if stat fails
              timestamp = Date.now();
            }
          }

          return { path: sessionUri, localPath, index, timestamp };
        })
        .filter(f => f.index >= 0)
        .sort((a, b) => a.index - b.index);

      return frames;
    } catch (error) {
      console.warn(
        `⚠️ [StreamStateRepository] Failed to collect frame metadata for ${agent}/${session}/${streamId}:`,
        error
      );
      return [];
    }
  }

  loadStreamLayout(agent: string, session: string): StreamLayoutState | null {
    const { layoutPath } = this.getStatePaths(agent, session);
    if (!layoutPath || !fs.existsSync(layoutPath)) {
      return null;
    }
    try {
      const raw = fs.readFileSync(layoutPath, 'utf-8');
      if (!raw.trim()) {
        return null;
      }
      return sanitizeLayoutStateRecord(JSON.parse(raw));
    } catch (error) {
      console.warn(
        `⚠️ [StreamStateRepository] Failed to load stream layout for ${agent}/${session}:`,
        error
      );
      return null;
    }
  }

  persistStreamLayout(agent: string, session: string, layout: StreamLayoutState): void {
    try {
      const normalized = sanitizeLayoutStateRecord({
        order: layout.order,
        minimized: layout.minimized,
        expanded: layout.expanded ?? null,
        updatedAt: Date.now(),
      });
      const payload: StreamLayoutState = normalized ?? {
        order: undefined,
        minimized: undefined,
        expanded: null,
        updatedAt: Date.now(),
      };
      const { layoutPath, baseDir } = this.getStatePaths(agent, session);
      if (!layoutPath) {
        return;
      }
      fs.mkdirSync(baseDir, { recursive: true });
      fs.writeFileSync(layoutPath, JSON.stringify(payload, null, 2), 'utf-8');
    } catch (error) {
      console.warn(
        `⚠️ [StreamStateRepository] Failed to persist stream layout for ${agent}/${session}:`,
        error
      );
    }
  }

  promoteRecordingAsset(
    agent: string,
    session: string,
    streamId: string,
    asset: {
      recordingPath: string;
      thumbnailPath?: string;
      durationMs?: number;
      turnIndex?: number;
    }
  ): void {
    try {
      if (
        !asset ||
        typeof asset.recordingPath !== 'string' ||
        asset.recordingPath.trim().length === 0
      ) {
        console.warn(
          `⚠️ [StreamStateRepository] promoteRecordingAsset called with invalid asset for ${streamId}`
        );
        return;
      }

      const currentState = this.loadState(agent, session);
      const existingSnapshot = currentState?.[streamId];
      if (!existingSnapshot) {
        console.warn(
          `⚠️ [StreamStateRepository] No existing snapshot found for ${streamId} during promotion`
        );
        return;
      }

      console.log(
        `🔄 [StreamStateRepository] Promoting recording asset for ${streamId}: ${asset.recordingPath}`
      );

      const now = Date.now();
      const existingMediaMetadata =
        existingSnapshot.media && typeof existingSnapshot.media === 'object'
          ? ((existingSnapshot.media as { metadata?: Record<string, unknown> | null }).metadata ??
            null)
          : null;

      const updatedMetadata: Record<string, unknown> = existingMediaMetadata
        ? { ...existingMediaMetadata }
        : {};

      updatedMetadata.recordingPath = asset.recordingPath;
      if (asset.thumbnailPath) {
        updatedMetadata.thumbnailPath = asset.thumbnailPath;
      } else if (updatedMetadata.thumbnailPath) {
        delete updatedMetadata.thumbnailPath;
      }
      updatedMetadata.recordingUpdatedAt = now;

      if (typeof asset.durationMs === 'number' && Number.isFinite(asset.durationMs)) {
        updatedMetadata.recordingDurationMs = asset.durationMs;
      } else if (updatedMetadata.recordingDurationMs) {
        delete updatedMetadata.recordingDurationMs;
      }

      if (typeof asset.turnIndex === 'number' && Number.isFinite(asset.turnIndex)) {
        updatedMetadata.turnIndex = asset.turnIndex;
        updatedMetadata.turnLabel = `Turn ${asset.turnIndex + 1}`;
      }

      const streamLabel =
        typeof existingSnapshot.title === 'string' && existingSnapshot.title.trim().length > 0
          ? existingSnapshot.title.trim()
          : existingSnapshot.media && typeof existingSnapshot.media === 'object'
            ? ((existingSnapshot.media as { label?: string | null }).label ?? null)
            : null;
      if (streamLabel) {
        updatedMetadata.streamLabel = streamLabel;
      }

      const previousRecording = existingSnapshot.recording?.current ?? null;
      const previousHistory = existingSnapshot.recording?.history ?? [];
      const historyCandidates: SnapshotRecordingAsset[] = [];

      if (
        previousRecording &&
        previousRecording.src &&
        previousRecording.src !== asset.recordingPath
      ) {
        historyCandidates.push(previousRecording);
      }
      if (Array.isArray(previousHistory)) {
        for (const entry of previousHistory) {
          if (entry && entry.src && entry.src !== asset.recordingPath) {
            historyCandidates.push(entry);
          }
        }
      }

      const normalizedRecordingInfo = normalizeSnapshotRecordingInfo({
        current: {
          src: asset.recordingPath,
          thumbnail: asset.thumbnailPath ?? null,
          updatedAt: now,
          durationMs: asset.durationMs,
          turnIndex: typeof asset.turnIndex === 'number' ? asset.turnIndex : undefined,
        },
        history: historyCandidates.length > 0 ? historyCandidates : undefined,
      });

      this.persistLiveStreamSnapshot(agent, session, streamId, {
        streamType: existingSnapshot.streamType ?? 'desktop',
        title: streamLabel ?? existingSnapshot.title ?? 'Desktop',
        status:
          existingSnapshot.status === 'running' ? 'ended' : (existingSnapshot.status ?? 'ended'),
        updatedAt: now,
        media: {
          kind: 'video',
          path: asset.recordingPath,
          mimeType: inferVideoMimeTypeFromPath(asset.recordingPath),
          label: streamLabel ?? existingSnapshot.title ?? 'Desktop',
          metadata: Object.keys(updatedMetadata).length > 0 ? updatedMetadata : null,
        },
        recording: normalizedRecordingInfo ?? undefined,
      });

      console.log(
        `✅ [StreamStateRepository] Successfully promoted recording to video snapshot for ${streamId}, status: ended`
      );
    } catch (error) {
      console.warn('⚠️ [StreamStateRepository] Failed to promote recording asset:', error);
    }
  }

  private cacheKey(agent: string, session: string): string {
    return `${agent}:${session}`;
  }

  private getStatePaths(agent: string, session: string) {
    const baseDir = this.storageManager.getFullFilePath(
      ['agents', agent, 'sessions', session, 'live-streams'],
      {
        ensureDirectory: true,
      }
    );
    const statePath = path.join(baseDir, 'state.json');
    const layoutPath = path.join(baseDir, 'layout.json');
    return { baseDir, statePath, layoutPath };
  }

  private tryResolveRemoteAccessService(): RemoteAccessService | null {
    try {
      if (container.isRegistered('RemoteAccessService')) {
        return container.resolve<RemoteAccessService>('RemoteAccessService');
      }
    } catch (error) {
      console.warn('⚠️ [StreamStateRepository] Failed to resolve RemoteAccessService:', error);
    }
    return null;
  }

  private syncSnapshotWithRemote(
    agent: string,
    session: string,
    streamId: string,
    snapshot: any
  ): void {
    try {
      const remoteAccessService = this.tryResolveRemoteAccessService();
      if (!remoteAccessService) {
        return;
      }

      const persisted = this.convertToPersistedSnapshot(session, streamId, snapshot);
      if (!persisted) {
        return;
      }

      const cacheKey = `${agent}:${session}:${streamId}`;
      const cacheEntry = this.remoteSnapshotSyncCache.get(cacheKey);
      const now = Date.now();

      const snapshotHashSource =
        persisted.kind === 'text'
          ? `${persisted.text ?? ''}|${persisted.label ?? ''}`
          : persisted.kind === 'image' || persisted.kind === 'video'
            ? `${persisted.path ?? ''}|${persisted.mimeType ?? ''}`
            : JSON.stringify({ kind: persisted.kind, metadata: persisted.metadata ?? null });
      const snapshotHash =
        snapshotHashSource.length > 1024
          ? `${snapshotHashSource.slice(0, 1024)}#${snapshotHashSource.length}`
          : snapshotHashSource;

      if (cacheEntry) {
        const interval = now - cacheEntry.lastSentAt;
        const unchanged = cacheEntry.lastHash === snapshotHash;
        if (unchanged && interval < StreamStateRepository.REMOTE_SNAPSHOT_MIN_INTERVAL_MS) {
          return;
        }
        if (!unchanged && interval < StreamStateRepository.REMOTE_SNAPSHOT_MIN_INTERVAL_MS / 4) {
          return;
        }
      }

      const updates: StreamSnapshotUpdates = {};
      const streamType = (snapshot.streamType ?? 'other') as string;
      if (streamType === 'terminal') {
        updates.terminalSnapshots = { [streamId]: persisted };
      } else if (streamType === 'browser' || streamType === 'app' || streamType === 'desktop') {
        updates.browserSnapshots = { [streamId]: persisted };
      } else if (
        streamType === 'image_annotation' &&
        (persisted.kind === 'image' || persisted.kind === 'video')
      ) {
        updates.browserSnapshots = { [streamId]: persisted };
      }
      if (session && session.trim().length > 0) {
        updates.sessionId = session.trim();
      }
      if (updates.browserSnapshots || updates.terminalSnapshots) {
        void remoteAccessService.updateStreamSnapshots(agent, updates).catch(error => {
          if (process.env.NODE_ENV !== 'production') {
            console.warn(
              `⚠️ [RemoteAccess] Failed to sync stream snapshot for ${agent}/${streamId}:`,
              error instanceof Error ? error.message : error
            );
          }
        });

        this.remoteSnapshotSyncCache.set(cacheKey, {
          lastSentAt: now,
          lastHash: snapshotHash,
        });
      }
    } catch (error) {
      if (process.env.NODE_ENV !== 'production') {
        console.warn('⚠️ [RemoteAccess] Snapshot sync error:', error);
      }
    }
  }

  private formatToExtension(format?: string | null): string {
    if (!format) {
      return 'png';
    }
    const normalized = format.toLowerCase();
    if (normalized === 'jpg' || normalized === 'jpeg') {
      return 'jpg';
    }
    if (normalized === 'png') {
      return 'png';
    }
    if (normalized === 'webp') {
      return 'webp';
    }
    if (normalized.startsWith('video/')) {
      return normalized.split('/')[1] || 'mp4';
    }
    return normalized;
  }

  private formatToMimeType(format?: string | null): string {
    if (!format) {
      return 'image/png';
    }
    const normalized = format.toLowerCase();
    if (normalized.startsWith('image/') || normalized.startsWith('video/')) {
      return normalized;
    }
    if (normalized === 'jpg' || normalized === 'jpeg') {
      return 'image/jpeg';
    }
    if (normalized === 'png') {
      return 'image/png';
    }
    if (normalized === 'webp') {
      return 'image/webp';
    }
    return `image/${normalized}`;
  }

  /**
   * Clear pending writes and sync cache for a session when it closes.
   * Note: No longer clears in-memory cache as we read directly from disk.
   */
  clearSessionState(agent: string, session: string): void {
    const cacheKey = this.cacheKey(agent, session);

    // Cancel any pending state write
    const existingPending = this.pendingStateWrites.get(cacheKey);
    if (existingPending) {
      clearTimeout(existingPending.timer);
      this.pendingStateWrites.delete(cacheKey);
    }

    // Clear remote snapshot sync cache for all streams in this session
    const sessionPrefix = `${cacheKey}:`;
    for (const key of this.remoteSnapshotSyncCache.keys()) {
      if (key.startsWith(sessionPrefix)) {
        this.remoteSnapshotSyncCache.delete(key);
      }
    }
  }

  private static enqueueFileWrite(
    key: string,
    task: () => Promise<void>,
    onError?: (error: unknown) => void
  ): void {
    const previous = StreamStateRepository.fileWriteQueues.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(task)
      .catch(error => {
        if (onError) {
          onError(error);
        } else {
          console.warn('⚠️ [StreamStateRepository] File write failed:', error);
        }
      });
    StreamStateRepository.fileWriteQueues.set(key, next);
  }

  /**
   * Wait for all pending file writes to complete.
   * Call this before exiting or when you need to ensure all writes are flushed.
   */
  async flushAllPendingWrites(): Promise<void> {
    const allWrites = Array.from(StreamStateRepository.fileWriteQueues.values());
    if (allWrites.length === 0) {
      return;
    }
    console.log(`🔄 [StreamStateRepository] Flushing ${allWrites.length} pending writes...`);
    await Promise.all(allWrites);
    console.log(`✅ [StreamStateRepository] All pending writes flushed`);
  }
}

const buildFileHistoryEntryFromMetadata = (
  metadataSource: Record<string, unknown> | null | undefined,
  snapshotText: string,
  snapshotFormat: string | undefined,
  updatedAt: number,
  streamId: string,
  title?: string | null
): FileStreamHistoryEntry | null => {
  if (!metadataSource) {
    return null;
  }

  const metadata = { ...metadataSource };
  const summaryCandidate =
    typeof metadata.statusMessage === 'string' && metadata.statusMessage.trim().length > 0
      ? metadata.statusMessage.trim()
      : null;
  const operation =
    typeof metadata.operation === 'string' && metadata.operation.trim().length > 0
      ? metadata.operation.trim()
      : null;
  const fallbackSummary = operation
    ? `${operation.replace(/_/g, ' ')}${title ? ` — ${title}` : ''}`
    : title
      ? `Updated ${title}`
      : 'File updated';
  const summary = summaryCandidate ?? fallbackSummary;
  const idCandidate =
    typeof metadata.eventId === 'string' && metadata.eventId.trim().length > 0
      ? metadata.eventId.trim()
      : null;
  const diffText = typeof metadata.diffText === 'string' ? (metadata.diffText as string) : null;
  const diffFormat =
    typeof metadata.diffFormat === 'string' ? (metadata.diffFormat as string) : null;

  return {
    id: idCandidate ?? `${streamId}-${updatedAt}`,
    summary,
    operation,
    updatedAt,
    snapshotText,
    snapshotFormat: snapshotFormat ?? null,
    diffText,
    diffFormat,
    metadata,
  };
};

const appendFileHistoryEntry = (
  existing: FileStreamHistoryEntry[] | undefined,
  entry: FileStreamHistoryEntry
): FileStreamHistoryEntry[] => {
  const deduped = [entry, ...(existing ?? [])].filter(
    (candidate, index, array) => array.findIndex(other => other.id === candidate.id) === index
  );
  return deduped.slice(0, MAX_FILE_HISTORY_ENTRIES);
};

const normalizeFileHistoryEntries = (value: unknown): FileStreamHistoryEntry[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  const results: FileStreamHistoryEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const record = item as Record<string, unknown>;
    const id =
      typeof record.id === 'string' && record.id.trim().length > 0 ? record.id.trim() : null;
    const summary =
      typeof record.summary === 'string' && record.summary.trim().length > 0
        ? record.summary.trim()
        : null;
    const snapshotText = typeof record.snapshotText === 'string' ? record.snapshotText : null;
    if (!id || !summary || snapshotText === null) {
      continue;
    }
    const entry: FileStreamHistoryEntry = {
      id,
      summary,
      operation:
        typeof record.operation === 'string' && record.operation.trim().length > 0
          ? record.operation.trim()
          : null,
      updatedAt:
        typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
          ? (record.updatedAt as number)
          : Date.now(),
      snapshotText,
      snapshotFormat: typeof record.snapshotFormat === 'string' ? record.snapshotFormat : null,
      diffText: typeof record.diffText === 'string' ? (record.diffText as string) : null,
      diffFormat: typeof record.diffFormat === 'string' ? (record.diffFormat as string) : null,
      metadata:
        record.metadata && typeof record.metadata === 'object'
          ? (record.metadata as Record<string, unknown>)
          : null,
    };
    results.push(entry);
    if (results.length >= MAX_FILE_HISTORY_ENTRIES) {
      break;
    }
  }
  return results;
};

export type { PersistFrameResult };
