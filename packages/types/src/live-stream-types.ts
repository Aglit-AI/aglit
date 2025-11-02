export interface LiveStreamEvent {
  type: string;
  streamId: string;
  streamName: string;
  frame?: string;
  timestamp: number;
}

export interface LiveStreamEventEnvelope {
  sessionId: string;
  agentId: string;
  event: LiveStreamEvent;
}
