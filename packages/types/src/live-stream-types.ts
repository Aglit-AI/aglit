import type { SessionLiveStreamMediaSnapshot } from './session-chat-types';
import type { StreamInteractionDefinition } from './stream-interaction-types';

export type LiveStreamType =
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

export type LiveStreamStatus = 'running' | 'ended' | 'error';

export interface LiveStreamEntry {
  streamId: string;
  title: string;
  streamType: LiveStreamType;
  updatedAt?: number;
  status?: LiveStreamStatus;
  recordingPath?: string | null;
  interaction?: StreamInteractionDefinition | null;
}

export interface LiveStreamUpdateEvent {
  type: 'live_stream_update';
  stream: LiveStreamEntry;
  media?: SessionLiveStreamMediaSnapshot | null;
  sessionId?: string | null;
}

export type LiveStreamEvent = LiveStreamUpdateEvent;
