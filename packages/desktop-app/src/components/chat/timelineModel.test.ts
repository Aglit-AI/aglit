import { sortTimelineRecordsByTimestamp } from './timelineModel';

describe('sortTimelineRecordsByTimestamp', () => {
  it('orders records by timestamp while preserving original order for ties', () => {
    const records = [
      { id: 'user-2', timestamp: '2026-07-07T12:00:02.000Z' },
      { id: 'thought-1', timestamp: '2026-07-07T12:00:01.000Z' },
      { id: 'user-1', timestamp: '2026-07-07T12:00:00.000Z' },
      { id: 'same-a', timestamp: '2026-07-07T12:00:03.000Z' },
      { id: 'same-b', timestamp: '2026-07-07T12:00:03.000Z' },
    ];

    expect(sortTimelineRecordsByTimestamp(records).map(record => record.id)).toEqual([
      'user-1',
      'thought-1',
      'user-2',
      'same-a',
      'same-b',
    ]);
  });

  it('keeps records without valid timestamps after timestamped records', () => {
    const records = [
      { id: 'missing' },
      { id: 'dated', timestamp: '2026-07-07T12:00:00.000Z' },
      { id: 'invalid', timestamp: 'not-a-date' },
    ];

    expect(sortTimelineRecordsByTimestamp(records).map(record => record.id)).toEqual([
      'dated',
      'missing',
      'invalid',
    ]);
  });
});