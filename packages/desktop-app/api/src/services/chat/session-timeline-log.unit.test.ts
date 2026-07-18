/// <reference types="jest" />
/** @jest-environment node */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  appendSessionTimelineEntry,
  ensureSessionTimeline,
  readRecentSessionTimelineEntries,
} from './session-timeline-log';

describe('session-timeline-log bounded storage and reads', () => {
  let tmpRoot: string;
  let sessionPath: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-timeline-bounds-'));
    sessionPath = path.join(tmpRoot, 'sessions', 'bounded-session');
    ensureSessionTimeline(sessionPath);
  });

  afterEach(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  it('compacts oversized entries while preserving the timeline identity', () => {
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_terminal',
      tool_use_id: 'tool-large',
      content: 'x'.repeat(2 * 1024 * 1024),
      timestamp: new Date().toISOString(),
    } as any);

    const chunkPath = path.join(sessionPath, 'timeline', 'chunk-000000.jsonl');
    expect(fs.statSync(chunkPath).size).toBeLessThan(512 * 1024);
    const [entry] = readRecentSessionTimelineEntries(sessionPath, { limit: 1 });
    expect(entry.tool_use_id).toBe('tool-large');
    expect((entry.metadata as any)?.timelineCompacted).toBe(true);
  });

  it('skips a legacy oversized line without loading the whole chunk', () => {
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'small-before',
      timestamp: new Date().toISOString(),
    } as any);
    const chunkPath = path.join(sessionPath, 'timeline', 'chunk-000000.jsonl');
    fs.appendFileSync(
      chunkPath,
      `${JSON.stringify({
        role: 'tool',
        sequence: 2,
        timestamp: new Date().toISOString(),
        content: 'x'.repeat(2 * 1024 * 1024),
      })}\n`
    );

    const recent = readRecentSessionTimelineEntries(sessionPath, { limit: 1 });
    expect(recent.map(entry => entry.content)).toEqual(['small-before']);
  });
});
