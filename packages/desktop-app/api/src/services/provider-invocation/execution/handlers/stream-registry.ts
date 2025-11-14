export interface BrowserStreamState {
  stop: () => Promise<void>;
  toolName?: string | null;
  streamId?: string | null;
}

export interface BrowserConsoleStreamState {
  stop: () => Promise<void>;
  toolName?: string | null;
  buffer: string[];
  maxLines: number;
}

export type DesktopStreamKind = 'app' | 'desktop';

export interface DesktopStreamDescriptor {
  streamId: string;
  windowId: string;
  windowIndex: number;
  windowNumber: number;
  label?: string | null;
}

export interface DesktopStreamState {
  stops: Array<() => Promise<void>>;
  toolName?: string | null;
  windowIds: string[];
  windowCount: number;
  firstFrameSent?: boolean;
  streams: DesktopStreamDescriptor[];
  streamKind: DesktopStreamKind;
  streamKey: string;
  startedAt?: number;
}

export interface AppStreamState extends DesktopStreamState {
  appBundleId: string | null;
  streamKind: 'app';
}

export class InvocationStreamRegistry {
  private readonly browserStreams = new Map<string, BrowserStreamState>();
  private readonly browserConsoleStreams = new Map<string, BrowserConsoleStreamState>();
  private readonly desktopStreams = new Map<string, Map<string, DesktopStreamState | AppStreamState>>();
  private readonly terminalStreams = new Map<string, Set<string>>();

  // Browser streams ---------------------------------------------------------

  hasBrowserStream(sessionId: string): boolean {
    return this.browserStreams.has(sessionId);
  }

  getBrowserStream(sessionId: string): BrowserStreamState | undefined {
    return this.browserStreams.get(sessionId);
  }

  setBrowserStream(sessionId: string, state: BrowserStreamState): void {
    this.browserStreams.set(sessionId, state);
  }

  deleteBrowserStream(sessionId: string): void {
    this.browserStreams.delete(sessionId);
  }

  // Browser console streams -------------------------------------------------

  getBrowserConsoleStream(sessionId: string): BrowserConsoleStreamState | undefined {
    return this.browserConsoleStreams.get(sessionId);
  }

  setBrowserConsoleStream(sessionId: string, state: BrowserConsoleStreamState): void {
    this.browserConsoleStreams.set(sessionId, state);
  }

  deleteBrowserConsoleStream(sessionId: string): void {
    this.browserConsoleStreams.delete(sessionId);
  }

  // Desktop streams ---------------------------------------------------------

  private ensureDesktopSessionMap(sessionId: string): Map<string, DesktopStreamState | AppStreamState> {
    let streams = this.desktopStreams.get(sessionId);
    if (!streams) {
      streams = new Map<string, DesktopStreamState | AppStreamState>();
      this.desktopStreams.set(sessionId, streams);
    }
    return streams;
  }

  setDesktopStreamState(sessionId: string, streamKey: string, state: DesktopStreamState | AppStreamState): void {
    const streams = this.ensureDesktopSessionMap(sessionId);
    streams.set(streamKey, state);
  }

  getDesktopStreamState(sessionId: string, streamKey: string): DesktopStreamState | AppStreamState | undefined {
    const streams = this.desktopStreams.get(sessionId);
    return streams?.get(streamKey);
  }

  deleteDesktopStreamState(sessionId: string, streamKey: string): void {
    const streams = this.desktopStreams.get(sessionId);
    if (!streams) {
      return;
    }
    streams.delete(streamKey);
    if (streams.size === 0) {
      this.desktopStreams.delete(sessionId);
    }
  }

  listDesktopStreamStates(sessionId: string): Array<[string, DesktopStreamState | AppStreamState]> {
    const streams = this.desktopStreams.get(sessionId);
    return streams ? Array.from(streams.entries()) : [];
  }

  hasDesktopStreams(predicate?: (state: DesktopStreamState | AppStreamState) => boolean): boolean {
    for (const sessionStreams of this.desktopStreams.values()) {
      for (const state of sessionStreams.values()) {
        if (!predicate || predicate(state)) {
          return true;
        }
      }
    }
    return false;
  }

  countDesktopStreams(): number {
    let count = 0;
    for (const sessionStreams of this.desktopStreams.values()) {
      count += sessionStreams.size;
    }
    return count;
  }

  // Terminal streams --------------------------------------------------------

  markTerminalStreamEnabled(sessionId: string, streamId: string): boolean {
    let streams = this.terminalStreams.get(sessionId);
    if (!streams) {
      streams = new Set<string>();
      this.terminalStreams.set(sessionId, streams);
    }
    if (streams.has(streamId)) {
      return false;
    }
    streams.add(streamId);
    return true;
  }

  markTerminalStreamDisabled(sessionId: string, streamId: string): boolean {
    const streams = this.terminalStreams.get(sessionId);
    if (!streams) {
      return false;
    }
    const existed = streams.delete(streamId);
    if (streams.size === 0) {
      this.terminalStreams.delete(sessionId);
    }
    return existed;
  }

  clearTerminalStreams(sessionId: string): void {
    this.terminalStreams.delete(sessionId);
  }
}
