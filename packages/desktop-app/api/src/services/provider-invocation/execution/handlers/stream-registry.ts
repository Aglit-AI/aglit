export interface BrowserStreamRecord {
  streamId: string;
  stop: () => Promise<void> | void;
}

export class InvocationStreamRegistry {
  private readonly browserStreams = new Map<string, BrowserStreamRecord>();

  registerBrowserStream(sessionId: string, record: BrowserStreamRecord): void {
    this.browserStreams.set(sessionId, record);
  }

  getBrowserStream(sessionId: string): BrowserStreamRecord | undefined {
    return this.browserStreams.get(sessionId);
  }

  removeBrowserStream(sessionId: string): BrowserStreamRecord | undefined {
    const record = this.browserStreams.get(sessionId);
    this.browserStreams.delete(sessionId);
    return record;
  }
}
