import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { LiveStream } from '@aglit-ai/types';

import { LiveStreamEventStore } from './live-stream-event-store';

describe('LiveStreamEventStore retention', () => {
  it('compacts the durable log and reloads only retained complete events', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'live-stream-event-retention-'));
    const storageManager = {
      getFullFilePath: (segments: string[]) => path.join(userData, ...segments),
    };
    const limits = LiveStreamEventStore as unknown as {
      MAX_EVENT_LOG_BYTES: number;
      COMPACTED_EVENT_LOG_TARGET_BYTES: number;
    };
    const originalMaxBytes = limits.MAX_EVENT_LOG_BYTES;
    const originalTargetBytes = limits.COMPACTED_EVENT_LOG_TARGET_BYTES;
    limits.MAX_EVENT_LOG_BYTES = 4 * 1024;
    limits.COMPACTED_EVENT_LOG_TARGET_BYTES = 2 * 1024;

    try {
      const store = new LiveStreamEventStore(storageManager as never);
      for (let index = 0; index < 40; index += 1) {
        await store.appendEvent('agent-1', 'session-1', {
          streamId: `stream-${index}`,
          sessionId: 'session-1',
          agentId: 'agent-1',
          timestamp: new Date(index).toISOString(),
          status: 'completed',
          type: 'tool',
          windowName: `event-${index}-${'x'.repeat(256)}`,
        } as LiveStream);
      }

      const logPath = path.join(userData, 'sessions', 'session-1', 'live-streams', 'events.jsonl');
      expect(fs.statSync(logPath).size).toBeLessThanOrEqual(4 * 1024);

      const reloaded = new LiveStreamEventStore(storageManager as never).loadEvents(
        'agent-1',
        'session-1'
      );
      expect(reloaded.length).toBeGreaterThan(0);
      expect(reloaded.at(-1)?.streamId).toBe('stream-39');
    } finally {
      limits.MAX_EVENT_LOG_BYTES = originalMaxBytes;
      limits.COMPACTED_EVENT_LOG_TARGET_BYTES = originalTargetBytes;
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});
