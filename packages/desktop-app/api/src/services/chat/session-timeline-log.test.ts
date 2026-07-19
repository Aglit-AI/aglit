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
});
