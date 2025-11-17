import type { StreamInteractionDefinition } from '@aglit-ai/types/dist/stream-interaction-types';
import type { LiveStreamType } from '@aglit-ai/types';

/**
 * @deprecated Use LiveStreamType from @aglit-ai/types instead
 * This type is kept for backward compatibility during migration
 */
export type SessionStreamType = LiveStreamType;

export type StreamMedia =
  | {
      kind: 'image';
      path: string;
      mimeType: string;
      label?: string | null;
      metadata?: Record<string, any> | null;
    }
  | {
      kind: 'video';
      path: string;
      mimeType: string;
      label?: string | null;
      metadata?: Record<string, any> | null;
    }
  | {
      kind: 'text';
      text: string;
      label?: string | null;
      metadata?: Record<string, any> | null;
      format?: 'plain' | 'ansi' | 'markdown';
    };

export interface ParsedFrameMedia {
  kind: 'image' | 'video';
  path: string;
  mimeType: string;
  label: string | null;
  updatedAt: number;
}

export interface PersistedStreamSnapshotPayload {
  kind: 'image' | 'video' | 'text';
  path?: string | null;
  mimeType?: string | null;
  text?: string | null;
  format?: 'plain' | 'ansi' | 'markdown';
  label?: string | null;
  updatedAt?: number | null;
  streamId?: string | null;
  sessionId?: string | null;
  metadata?: Record<string, any> | null;
  interaction?: StreamInteractionDefinition | null;
}

export interface FileStreamHistoryEntry {
  id: string;
  summary: string;
  operation?: string | null;
  updatedAt: number;
  snapshotText: string;
  snapshotFormat?: string | null;
  beforeSnapshot?: string | null;
  diffText?: string | null;
  diffFormat?: string | null;
  metadata?: Record<string, unknown> | null;
}
