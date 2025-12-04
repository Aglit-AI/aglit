import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import { FileStorageManager } from '../file-storage-manager';

interface WindowStreamRecord {
  windowId: string;
  streamId: string;
  browserId: string;
  appId?: string;
  appName?: string;
  windowName?: string;
  updatedAt: number;
}

interface PersistedWindowStreamData {
  windows: Record<string, WindowStreamRecord>;
  browserMap: Record<string, string>;
}

interface RegisterWindowStreamParams {
  agentId: string;
  sessionId: string;
  browserId: string;
  windowId: string;
  streamId: string;
  appId?: string;
  appName?: string;
  windowName?: string;
}

@singleton()
export class WindowStreamRegistry {
  private sessionMappings: Map<string, Map<string, WindowStreamRecord>> = new Map();
  private browserLookup: Map<string, string> = new Map();
  private loadedSessions: Set<string> = new Set();

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  private sessionKey(agentId: string, sessionId: string): string {
    return `${agentId}::${sessionId}`;
  }

  private browserKey(sessionKey: string, browserId: string): string {
    return `${sessionKey}::${browserId}`;
  }

  private getPersistPath(agentId: string, sessionId: string): string {
    return this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'browser'],
      { ensureDirectory: true }
    );
  }

  private async persistSession(agentId: string, sessionId: string): Promise<void> {
    const key = this.sessionKey(agentId, sessionId);
    const sessionMap = this.sessionMappings.get(key);
    const data: PersistedWindowStreamData = { windows: {}, browserMap: {} };

    if (sessionMap) {
      for (const [windowId, record] of sessionMap.entries()) {
        data.windows[windowId] = record;
      }
    }

    const prefix = `${key}::`;
    for (const [lookupKey, windowId] of this.browserLookup.entries()) {
      if (lookupKey.startsWith(prefix)) {
        const browserId = lookupKey.slice(prefix.length);
        data.browserMap[browserId] = windowId;
      }
    }

    const persistPath = this.getPersistPath(agentId, sessionId);
    const filePath = path.join(persistPath, 'window-streams.json');
    await fs.promises.writeFile(filePath, JSON.stringify(data, null, 2), 'utf-8');
  }

  async ensureSessionLoaded(agentId: string, sessionId: string): Promise<void> {
    const key = this.sessionKey(agentId, sessionId);
    if (this.loadedSessions.has(key)) {
      return;
    }
    const persistPath = this.getPersistPath(agentId, sessionId);
    const filePath = path.join(persistPath, 'window-streams.json');
    try {
      const raw = await fs.promises.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as PersistedWindowStreamData;
      const sessionMap = new Map<string, WindowStreamRecord>();
      if (parsed.windows) {
        for (const [windowId, record] of Object.entries(parsed.windows)) {
          sessionMap.set(windowId, record);
        }
      }
      this.sessionMappings.set(key, sessionMap);
      if (parsed.browserMap) {
        for (const [browserId, windowId] of Object.entries(parsed.browserMap)) {
          this.browserLookup.set(this.browserKey(key, browserId), windowId);
        }
      }
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        console.warn('⚠️ [WindowStreamRegistry] Failed to load window stream mappings:', error);
      }
      this.sessionMappings.set(key, new Map());
    }
    this.loadedSessions.add(key);
  }

  async registerStream(params: RegisterWindowStreamParams): Promise<void> {
    const { agentId, sessionId, browserId, windowId, streamId, appId, appName, windowName } =
      params;
    await this.ensureSessionLoaded(agentId, sessionId);
    const key = this.sessionKey(agentId, sessionId);
    let sessionMap = this.sessionMappings.get(key);
    if (!sessionMap) {
      sessionMap = new Map();
      this.sessionMappings.set(key, sessionMap);
    }

    const record: WindowStreamRecord = {
      windowId,
      streamId,
      browserId,
      appId,
      appName,
      windowName,
      updatedAt: Date.now(),
    };

    sessionMap.set(windowId, record);
    this.browserLookup.set(this.browserKey(key, browserId), windowId);
    await this.persistSession(agentId, sessionId);
  }

  getWindowIdForBrowser(agentId: string, sessionId: string, browserId: string): string | undefined {
    const key = this.sessionKey(agentId, sessionId);
    return this.browserLookup.get(this.browserKey(key, browserId));
  }

  getRecordForWindow(agentId: string, sessionId: string, windowId: string): WindowStreamRecord | null {
    const key = this.sessionKey(agentId, sessionId);
    const sessionMap = this.sessionMappings.get(key);
    if (!sessionMap) {
      return null;
    }
    return sessionMap.get(windowId) ?? null;
  }

  clearSession(agentId: string, sessionId: string): void {
    const key = this.sessionKey(agentId, sessionId);
    this.sessionMappings.delete(key);
    this.loadedSessions.delete(key);

    const prefix = `${key}::`;
    for (const lookupKey of Array.from(this.browserLookup.keys())) {
      if (lookupKey.startsWith(prefix)) {
        this.browserLookup.delete(lookupKey);
      }
    }
  }
}
