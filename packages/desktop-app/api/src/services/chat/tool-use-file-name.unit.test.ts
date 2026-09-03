import { buildToolUseFileName, formatToolUseFileTimestamp } from './tool-use-file-name';

describe('tool-use file timestamps', () => {
  it('keeps milliseconds in tool-use filenames', () => {
    expect(formatToolUseFileTimestamp('2026-09-03T04:42:01.585Z')).toBe(
      '2026-09-03T04-42-01-585Z'
    );
    expect(
      buildToolUseFileName('2026-09-03T04:42:01.585Z', '523cfadd-f2d6-4afc-9d02-8b711f20396c')
    ).toBe('2026-09-03T04-42-01-585Z_523cfadd-f2d6-4afc-9d02-8b711f20396c.json');
  });

  it('preserves second-only ISO timestamps without inventing millis', () => {
    expect(formatToolUseFileTimestamp('2026-09-03T04:42:01Z')).toBe('2026-09-03T04-42-01Z');
  });
});
