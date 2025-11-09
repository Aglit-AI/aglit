export type LiveStreamMedia =
  | {
      kind: 'text';
      text?: string | null;
      label?: string | null;
      format?: string; // 'ansi', 'plain', 'markdown', etc.
      metadata?: Record<string, unknown> | null;
    }
  | {
      kind: 'image' | 'video';
      path?: string | null;
      mimeType?: string | null;
      label?: string | null;
      metadata?: Record<string, unknown> | null;
    };

export interface LiveStreamEvent {
  type: string;
  streamId: string;
  streamName: string;
  frame?: string;
  media?: LiveStreamMedia | null;
  status?: 'running' | 'ended' | 'error';
  timestamp: number;
  metadata?: Record<string, unknown> | null;
}

export interface LiveStreamEventEnvelope {
  sessionId: string;
  agentId: string;
  event: LiveStreamEvent;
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
