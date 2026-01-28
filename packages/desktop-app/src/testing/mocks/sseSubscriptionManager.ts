export interface ActiveSession {
  streamId: string;
  agentId: string;
  sessionId?: string;
  startTime: number;
  status?: 'active' | 'stopped' | 'ended';
  lastActivity: number;
  agentName?: string;
  title?: string;
  provider?: string;
  messageStreamActive?: boolean;
  hasPendingApproval?: boolean;
  prewarm?: boolean;
}

type ConnectionListener = (
  state: 'disconnected' | 'connecting' | 'connected' | 'reconnecting'
) => void;

class MockSseSubscriptionManager {
  private sessions: Map<string, ActiveSession> = new Map();
  private listeners: Set<(immediate?: boolean) => void> = new Set();
  private connectionListeners: Set<ConnectionListener> = new Set();
  private connectionState: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' =
    'disconnected';
  private recentlyEnded: Set<string> = new Set();

  getSession(sessionId: string): ActiveSession | undefined {
    return this.sessions.get(sessionId);
  }

  markSessionStoppedLocally(sessionId: string, _options?: { suppressEnded?: boolean }): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.status = 'stopped';
      this.notify();
    }
  }

  getSessionsMap(): Record<string, ActiveSession> {
    return Object.fromEntries(this.sessions.entries());
  }

  getRecentlyEndedSessionIds(): string[] {
    return Array.from(this.recentlyEnded.values());
  }

  subscribe(callback: (immediate?: boolean) => void): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  getConnectionState(): 'disconnected' | 'connecting' | 'connected' | 'reconnecting' {
    return this.connectionState;
  }

  subscribeToConnectionState(callback: ConnectionListener): () => void {
    this.connectionListeners.add(callback);
    callback(this.connectionState);
    return () => {
      this.connectionListeners.delete(callback);
    };
  }

  forceRefresh(): void {
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener(true);
    }
  }
}

export const sseSubscriptionManager = new MockSseSubscriptionManager();
