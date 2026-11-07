import * as fs from 'fs';
import * as path from 'path';

import { inject, singleton } from 'tsyringe';

import type { LiveStream } from '@aglit-ai/types';

import { getCanonicalSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { FileStorageManager } from '../core/file-storage-manager';

@singleton()
export class LiveStreamEventStore {
  private static readonly MAX_CACHED_EVENTS_PER_SESSION = 500;
  private static readonly MAX_EVENT_SERIALIZED_BYTES = 64 * 1024;
  private static readonly MAX_EVENT_LOG_BYTES = 8 * 1024 * 1024;
  private static readonly COMPACTED_EVENT_LOG_TARGET_BYTES = 4 * 1024 * 1024;
  private static readonly MAX_STRING_CHARS = 8_192;
  private static readonly MAX_HEAVY_STRING_CHARS = 1_536;

  private readonly eventCache = new Map<string, LiveStream[]>();
  private readonly writeQueues = new Map<string, Promise<void>>();

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  async appendEvent(employeeId: string, sessionId: string, event: LiveStream): Promise<void> {
    const key = this.cacheKey(employeeId, sessionId);

    const eventToPersist = this.prepareEventForPersistence(event);

    const events = this.eventCache.get(key) ?? [];
    events.push(eventToPersist);
    if (events.length > LiveStreamEventStore.MAX_CACHED_EVENTS_PER_SESSION) {
      events.splice(0, events.length - LiveStreamEventStore.MAX_CACHED_EVENTS_PER_SESSION);
    }
    this.eventCache.set(key, events);

    const logPath = this.getEventLogPath(employeeId, sessionId);
    const serialized = this.serializeEventWithinBudget(eventToPersist);
    await this.enqueueWrite(logPath, `${serialized}\n`, this.serializeCompactedLog(events));
  }

  loadEvents(employeeId: string, sessionId: string): LiveStream[] {
    const key = this.cacheKey(employeeId, sessionId);
    if (this.eventCache.has(key)) {
      return [...(this.eventCache.get(key) ?? [])];
    }

    const logPath = this.getEventLogPath(employeeId, sessionId, { ensureParent: false });
    if (!fs.existsSync(logPath)) {
      this.eventCache.set(key, []);
      return [];
    }

    try {
      const raw = this.readEventLogTail(logPath);
      const lines = raw.split(/\r?\n/).filter(Boolean);
      const parsed = lines
        .map(line => {
          try {
            return JSON.parse(line) as LiveStream;
          } catch {
            return null;
          }
        })
        .filter((entry): entry is LiveStream => entry !== null);
      const sanitized = this.limitEventList(
        parsed.map(entry => this.prepareEventForPersistence(entry))
      );
      this.eventCache.set(key, sanitized);
      return [...sanitized];
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamEventStore] Failed to load events for ${employeeId}/${sessionId}:`,
        error
      );
      this.eventCache.set(key, []);
      return [];
    }
  }

  clear(employeeId: string, sessionId: string): void {
    const key = this.cacheKey(employeeId, sessionId);
    this.eventCache.delete(key);
    const logPath = this.getEventLogPath(employeeId, sessionId, { ensureParent: false });
    try {
      if (fs.existsSync(logPath)) {
        fs.unlinkSync(logPath);
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamEventStore] Failed to clear event log for ${employeeId}/${sessionId}:`,
        error
      );
    }
  }

  private cacheKey(employeeId: string, sessionId: string): string {
    return `${employeeId}:${sessionId}`;
  }

  private getEventLogPath(
    employeeId: string,
    sessionId: string,
    options: { ensureParent?: boolean } = { ensureParent: true }
  ): string {
    const ensureParent = options.ensureParent !== false;
    const fullPath = path.join(
      getCanonicalSessionPath(this.storageManager, sessionId, {
        employeeId,
        ensureDirectory: ensureParent,
        ensureParent,
      }),
      'live-streams',
      'events.jsonl'
    );

    if (ensureParent) {
      const parentDir = path.dirname(fullPath);
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }
      return fullPath;
    }

    if (fs.existsSync(fullPath)) {
      return fullPath;
    }

    return fullPath;
  }

  private async enqueueWrite(filePath: string, data: string, compactedData: string): Promise<void> {
    const previous = this.writeQueues.get(filePath) ?? Promise.resolve();
    const next = previous
      .catch(() => {
        // Ignore previous errors to keep queue moving
      })
      .then(async () => {
        try {
          await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
          const currentBytes = await fs.promises
            .stat(filePath)
            .then(stat => stat.size)
            .catch(() => 0);
          if (
            currentBytes + Buffer.byteLength(data, 'utf8') >
            LiveStreamEventStore.MAX_EVENT_LOG_BYTES
          ) {
            const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
            try {
              await fs.promises.writeFile(temporaryPath, compactedData, 'utf8');
              await fs.promises.rename(temporaryPath, filePath);
            } finally {
              await fs.promises.rm(temporaryPath, { force: true }).catch(() => undefined);
            }
          } else {
            await fs.promises.appendFile(filePath, data, 'utf-8');
          }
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

  private readEventLogTail(filePath: string): string {
    const stat = fs.statSync(filePath);
    const bytesToRead = Math.min(stat.size, LiveStreamEventStore.MAX_EVENT_LOG_BYTES);
    const start = Math.max(0, stat.size - bytesToRead);
    const buffer = Buffer.allocUnsafe(bytesToRead);
    const descriptor = fs.openSync(filePath, 'r');
    try {
      const bytesRead = fs.readSync(descriptor, buffer, 0, bytesToRead, start);
      let raw = buffer.subarray(0, bytesRead).toString('utf8');
      if (start > 0) {
        const firstCompleteLine = raw.indexOf('\n');
        raw = firstCompleteLine >= 0 ? raw.slice(firstCompleteLine + 1) : '';
      }
      return raw;
    } finally {
      fs.closeSync(descriptor);
    }
  }

  private serializeCompactedLog(events: LiveStream[]): string {
    const selected: string[] = [];
    let selectedBytes = 0;
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const line = `${this.serializeEventWithinBudget(events[index])}\n`;
      const lineBytes = Buffer.byteLength(line, 'utf8');
      if (
        selected.length > 0 &&
        selectedBytes + lineBytes > LiveStreamEventStore.COMPACTED_EVENT_LOG_TARGET_BYTES
      ) {
        break;
      }
      selected.push(line);
      selectedBytes += lineBytes;
    }
    return selected.reverse().join('');
  }

  private limitEventList(events: LiveStream[]): LiveStream[] {
    if (events.length <= LiveStreamEventStore.MAX_CACHED_EVENTS_PER_SESSION) {
      return events;
    }
    return events.slice(-LiveStreamEventStore.MAX_CACHED_EVENTS_PER_SESSION);
  }

  private prepareEventForPersistence(event: LiveStream): LiveStream {
    const sanitizeValue = (value: unknown, key?: string): unknown => {
      if (typeof value === 'string') {
        if (key === 'appIcon' && value.startsWith('data:image/')) {
          return null;
        }
        const maxChars =
          key === 'frame' ||
          key === 'before' ||
          key === 'after' ||
          key === 'diff' ||
          key === 'snapshotText' ||
          key === 'beforeSnapshot' ||
          key === 'diffText'
            ? LiveStreamEventStore.MAX_HEAVY_STRING_CHARS
            : LiveStreamEventStore.MAX_STRING_CHARS;
        if (value.length <= maxChars) {
          return value;
        }
        const truncatedChars = value.length - maxChars;
        return `${value.slice(0, maxChars)}\n\n[Truncated ${truncatedChars.toLocaleString()} characters for live stream]`;
      }

      if (Array.isArray(value)) {
        const maxEntries =
          key === 'frames'
            ? 4
            : key === 'annotations'
              ? 20
              : LiveStreamEventStore.MAX_CACHED_EVENTS_PER_SESSION;
        const sliced = value.length > maxEntries ? value.slice(value.length - maxEntries) : value;
        return sliced.map(item => sanitizeValue(item));
      }

      if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const [childKey, childValue] of Object.entries(record)) {
          if (childKey === 'snapshot') {
            continue;
          }
          if (childKey === 'frame') {
            // Deprecated raw frame payload can be very large.
            continue;
          }
          out[childKey] = sanitizeValue(childValue, childKey);
        }
        return out;
      }

      return value;
    };

    const sanitized = sanitizeValue(event) as LiveStream;
    return sanitized;
  }

  private serializeEventWithinBudget(event: LiveStream): string {
    const serialized = JSON.stringify(event);
    if (Buffer.byteLength(serialized, 'utf8') <= LiveStreamEventStore.MAX_EVENT_SERIALIZED_BYTES) {
      return serialized;
    }

    const withoutFrames: LiveStream = {
      ...event,
      frame: undefined,
      appIcon: null,
      frames: event.frames?.length
        ? event.frames.map(frame => {
            if (frame.type !== 'file') {
              return frame;
            }
            return {
              ...frame,
              before: null,
              diff: null,
              after:
                typeof frame.after === 'string'
                  ? frame.after.slice(0, LiveStreamEventStore.MAX_HEAVY_STRING_CHARS)
                  : frame.after,
              metadata: frame.metadata
                ? {
                    filePath:
                      typeof frame.metadata.filePath === 'string'
                        ? frame.metadata.filePath
                        : undefined,
                    sessionReadPath:
                      typeof frame.metadata.sessionReadPath === 'string'
                        ? frame.metadata.sessionReadPath
                        : undefined,
                    sharedPath:
                      typeof frame.metadata.sharedPath === 'string'
                        ? frame.metadata.sharedPath
                        : undefined,
                    snapshotFormat:
                      typeof frame.metadata.snapshotFormat === 'string'
                        ? frame.metadata.snapshotFormat
                        : undefined,
                  }
                : frame.metadata,
            };
          })
        : event.frames,
    };

    const compactSerialized = JSON.stringify(withoutFrames);
    if (
      Buffer.byteLength(compactSerialized, 'utf8') <=
      LiveStreamEventStore.MAX_EVENT_SERIALIZED_BYTES
    ) {
      return compactSerialized;
    }

    const minimal: LiveStream = {
      streamId: event.streamId,
      sessionId: event.sessionId,
      employeeId: event.employeeId,
      appId: event.appId,
      appName: event.appName,
      appIcon: null,
      windowId: event.windowId,
      windowName: event.windowName,
      timestamp: event.timestamp,
      createdAt: event.createdAt,
      updatedAt: event.updatedAt,
      status: event.status,
      type: event.type,
    };
    return JSON.stringify(minimal);
  }
}
