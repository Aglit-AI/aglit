import type { StreamInteractionDefinition } from '@aglit-ai/types/dist/stream-interaction-types';

export type SessionStreamType =
  | 'browser'
  | 'desktop'
  | 'app'
  | 'terminal'
  | 'asset'
  | 'annotation'
  | 'tool'
  | 'delegate'
  | 'agent'
  | 'system'
  | 'other';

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
