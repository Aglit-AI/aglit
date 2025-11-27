import * as fs from 'fs';
import * as path from 'path';

import { inject, singleton } from 'tsyringe';

import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

import { FileStorageManager } from '../core/file-storage-manager';

@singleton()
export class LiveStreamEventStore {
  private readonly eventCache = new Map<string, LiveStreamEvent[]>();
  private readonly writeQueues = new Map<string, Promise<void>>();

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  async appendEvent(agentId: string, sessionId: string, event: LiveStreamEvent): Promise<void> {
    const key = this.cacheKey(agentId, sessionId);

    const eventType = event.type ?? event.appId ?? '';
    const shouldTrimFrame =
      typeof event?.frame === 'string' && event.frame.length > 0 && /_frame$/.test(eventType);
    // Drop heavy snapshot payloads and inline preview paths from events; state.json tracks current state.
    const { metadata, ...rest } = event as LiveStreamEvent & { metadata?: Record<string, unknown> };
    const sanitizedMetadata =
      metadata && typeof metadata === 'object'
        ? (() => {
            const { snapshot, ...metaRest } = metadata;
            return metaRest;
          })()
        : metadata;

    const eventToPersist: LiveStreamEvent = shouldTrimFrame
      ? ({ ...rest, metadata: sanitizedMetadata, frame: undefined } as LiveStreamEvent)
      : ({ ...rest, metadata: sanitizedMetadata } as LiveStreamEvent);

    const events = this.eventCache.get(key) ?? [];
    events.push(eventToPersist);
    this.eventCache.set(key, events);

    if (shouldTrimFrame) {
      // Skip persisting raw frame payloads to avoid large disk writes; metadata is kept in state.json
      return;
    }

    const logPath = this.getEventLogPath(agentId, sessionId);
    await this.enqueueWrite(logPath, JSON.stringify(eventToPersist) + '\n');
  }

  loadEvents(agentId: string, sessionId: string): LiveStreamEvent[] {
    const key = this.cacheKey(agentId, sessionId);
    if (this.eventCache.has(key)) {
      return [...(this.eventCache.get(key) ?? [])];
    }

    const logPath = this.getEventLogPath(agentId, sessionId, { ensureParent: false });
    if (!fs.existsSync(logPath)) {
      this.eventCache.set(key, []);
      return [];
    }

    try {
      const raw = fs.readFileSync(logPath, 'utf-8');
      const lines = raw.split(/\r?\n/).filter(Boolean);
      const parsed = lines
        .map(line => {
          try {
            return JSON.parse(line) as LiveStreamEvent;
          } catch {
            return null;
          }
        })
        .filter((entry): entry is LiveStreamEvent => entry !== null);
      this.eventCache.set(key, parsed);
      return [...parsed];
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamEventStore] Failed to load events for ${agentId}/${sessionId}:`,
        error
      );
      this.eventCache.set(key, []);
      return [];
    }
  }

  clear(agentId: string, sessionId: string): void {
    const key = this.cacheKey(agentId, sessionId);
    this.eventCache.delete(key);
    const logPath = this.getEventLogPath(agentId, sessionId, { ensureParent: false });
    const legacyPath = this.getLegacyEventLogPath(agentId, sessionId);
    try {
      if (fs.existsSync(logPath)) {
        fs.unlinkSync(logPath);
      }
      if (legacyPath !== logPath && fs.existsSync(legacyPath)) {
        fs.unlinkSync(legacyPath);
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamEventStore] Failed to clear event log for ${agentId}/${sessionId}:`,
        error
      );
    }
  }

  private cacheKey(agentId: string, sessionId: string): string {
    return `${agentId}:${sessionId}`;
  }

  private getEventLogPath(
    agentId: string,
    sessionId: string,
    options: { ensureParent?: boolean } = { ensureParent: true }
  ): string {
    const ensureParent = options.ensureParent !== false;
    const segments = ['agents', agentId, 'sessions', sessionId, 'live-streams', 'events.jsonl'];
    const fullPath = this.storageManager.getFullFilePath(segments, {
      ensureParent,
    });

    if (ensureParent) {
      this.migrateLegacyEventLog(agentId, sessionId, fullPath);
      const parentDir = path.dirname(fullPath);
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }
      return fullPath;
    }

    if (fs.existsSync(fullPath)) {
      return fullPath;
    }

    const legacyPath = this.getLegacyEventLogPath(agentId, sessionId);
    if (fs.existsSync(legacyPath)) {
      return legacyPath;
    }

    return fullPath;
  }

  private getLegacyEventLogPath(agentId: string, sessionId: string): string {
    return this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'live-stream', 'events.jsonl'],
      { ensureParent: false }
    );
  }

  private migrateLegacyEventLog(agentId: string, sessionId: string, targetPath: string): void {
    const legacyPath = this.getLegacyEventLogPath(agentId, sessionId);
    if (!fs.existsSync(legacyPath)) {
      return;
    }

    try {
      const parentDir = path.dirname(targetPath);
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }

      if (!fs.existsSync(targetPath)) {
        fs.renameSync(legacyPath, targetPath);
      } else {
        const legacyContent = fs.readFileSync(legacyPath);
        if (legacyContent.length > 0) {
          fs.appendFileSync(targetPath, legacyContent);
        }
        fs.rmSync(legacyPath, { force: true });
      }

      const legacyDir = path.dirname(legacyPath);
      try {
        const remaining = fs.readdirSync(legacyDir);
        if (remaining.length === 0) {
          fs.rmdirSync(legacyDir);
        }
      } catch {
        // Best-effort cleanup
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamEventStore] Failed to migrate legacy event log for ${agentId}/${sessionId}:`,
        error
      );
    }
  }

  private async enqueueWrite(filePath: string, data: string): Promise<void> {
    const previous = this.writeQueues.get(filePath) ?? Promise.resolve();
    const next = previous
      .catch(() => {
        // Ignore previous errors to keep queue moving
      })
      .then(async () => {
        try {
          await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
          await fs.promises.appendFile(filePath, data, 'utf-8');
        } catch (error) {
          console.warn(`⚠️ [LiveStreamEventStore] Failed to append to ${filePath}:`, error);
          throw error;
        }
      });

    this.writeQueues.set(filePath, next);
    try {
      await next;
    } finally {
      if (this.writeQueues.get(filePath) === next) {
        this.writeQueues.delete(filePath);
      }
    }
  }
}
