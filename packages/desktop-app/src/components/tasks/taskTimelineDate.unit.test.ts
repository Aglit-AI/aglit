import { timelineDayKey } from './taskTimelineDate';

describe('timelineDayKey', () => {
  it('preserves literal scheduled dates and rejects impossible dates', () => {
    expect(timelineDayKey('2026-10-01')).toBe('2026-10-01');
    expect(timelineDayKey('2026-02-31')).toBeNull();
    expect(timelineDayKey('not-a-date')).toBeNull();
  });

  it('groups timestamps by the viewer local date rather than UTC day', () => {
    const originalTimezone = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      expect(timelineDayKey('2026-10-01T06:30:00Z')).toBe('2026-09-30');
    } finally {
      if (originalTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = originalTimezone;
    }
  });
});