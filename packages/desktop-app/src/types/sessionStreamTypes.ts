import type { StreamInteractionDefinition } from './streamInteractionTypes';

export type SessionStreamType =
  | 'browser'
  | 'app'
  | 'desktop'
  | 'terminal'
  | 'annotation'
  | 'delegate'
  | 'agent'
  | 'tool'
  | 'system'
  | 'other';

export type StreamMedia =
  | {
      kind: 'image';
      src: string;
      mimeType: string;
      label?: string | null;
      metadata?: Record<string, any> | null;
    }
  | {
      kind: 'video';
      src: string;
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
  src: string;
  mimeType: string;
  label: string | null;
  updatedAt: number;
}

export interface PersistedStreamSnapshotPayload {
  kind: 'image' | 'video' | 'text';
  src?: string | null;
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
