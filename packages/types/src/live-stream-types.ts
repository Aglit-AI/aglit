export interface LiveStreamMedia {
  kind: 'text' | 'image' | 'video';
  text?: string | null;
  src?: string | null;
  mimeType?: string | null;
  label?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface LiveStreamEvent {
  type: string;
  streamId: string;
  streamName: string;
  frame?: string;
  media?: LiveStreamMedia | null;
  status?: 'running' | 'ended' | 'error';
  timestamp: number;
}

export interface LiveStreamEventEnvelope {
  sessionId: string;
  agentId: string;
  event: LiveStreamEvent;
}
