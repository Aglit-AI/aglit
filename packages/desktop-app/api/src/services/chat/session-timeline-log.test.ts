/// <reference types="jest" />
/** @jest-environment node */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  appendSessionTimelineEntry,
  ensureSessionTimeline,
  getSessionTimelineRoleCounts,
  readFirstSessionTimelineEntries,
  readRecentSessionTimelineEntries,
  readSessionUserTurnTimestamps,
} from './session-timeline-log';

describe('session-timeline-log', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-timeline-log-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('reads newest matching entries with limit and offset across chunks', () => {
    const sessionPath = path.join(tmpRoot, 'sessions', 'session-windowed');
    ensureSessionTimeline(sessionPath);

    for (let index = 0; index < 150; index += 1) {
      appendSessionTimelineEntry(sessionPath, {
        role: index % 3 === 0 ? 'tool' : 'user',
        content: `entry-${index}`,
        timestamp: new Date(1780000000000 + index).toISOString(),
      } as any);
    }

    const page = readRecentSessionTimelineEntries(sessionPath, {
      limit: 5,
      offset: 10,
      predicate: entry => entry.role === 'user',
    });

    expect(page.map(entry => entry.content)).toEqual([
      'entry-128',
      'entry-130',
      'entry-131',
      'entry-133',
      'entry-134',
    ]);
    expect(getSessionTimelineRoleCounts(sessionPath)).toMatchObject({
      user: 100,
      tool: 50,
    });
  });

  it('reads only the timeline prefix needed by provider routing', () => {
    const sessionPath = path.join(tmpRoot, 'sessions', 'session-provider-prefix');
    ensureSessionTimeline(sessionPath);
    for (let index = 0; index < 150; index += 1) {
      appendSessionTimelineEntry(sessionPath, {
        role: index === 0 ? 'assistant' : 'tool',
        content: `entry-${index}`,
        timestamp: new Date(1780000000000 + index).toISOString(),
      } as any);
    }

    const entries = readFirstSessionTimelineEntries(sessionPath, 5);

    expect(entries.map(entry => entry.content)).toEqual([
      'entry-0',
      'entry-1',
      'entry-2',
      'entry-3',
      'entry-4',
    ]);
  });

  it('records user-turn timestamps on the timeline manifest', () => {
    const sessionPath = path.join(tmpRoot, 'sessions', 'session-user-turns');
    ensureSessionTimeline(sessionPath);

    const first = Date.parse('2026-09-05T12:00:00.000Z');
    const second = Date.parse('2026-09-05T12:01:00.000Z');
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'first',
      timestamp: new Date(first).toISOString(),
    } as any);
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      content: 'noise',
      timestamp: new Date(first + 1).toISOString(),
    } as any);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'second',
      timestamp: new Date(second).toISOString(),
    } as any);

    expect(readSessionUserTurnTimestamps(sessionPath)).toEqual([first, second]);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(sessionPath, 'timeline', 'manifest.json'), 'utf-8')
    ) as { userTurnTimestamps?: number[] };
    expect(manifest.userTurnTimestamps).toEqual([first, second]);
    expect(fs.existsSync(path.join(sessionPath, 'timeline', 'user-turns.jsonl'))).toBe(false);
  });
});
