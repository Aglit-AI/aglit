import { describe, expect, it } from '@jest/globals';

import { parseSseJsonData, splitSseBuffer } from './sse';

describe('SSE parsing', () => {
  it.each(['\n\n', '\r\n\r\n'])('extracts an initial snapshot terminated by %j', separator => {
    const payload = { type: 'sessions', sessions: [{ sessionId: 'active-chat' }] };
    const { segments, remainder } = splitSseBuffer(`data:${JSON.stringify(payload)}${separator}`);

    expect(remainder).toBe('');
    expect(segments).toHaveLength(1);
    expect(parseSseJsonData(segments[0])).toEqual(payload);
  });

  it('accepts SSE metadata and multiline data fields', () => {
    const segment = [
      'event: sessions',
      'id: 1',
      'data: {"type":"sessions",',
      'data: "sessions":[]}',
    ].join('\r\n');

    expect(parseSseJsonData(segment)).toEqual({ type: 'sessions', sessions: [] });
  });
});
