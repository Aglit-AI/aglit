import { deriveQueuedTodoPendingCount, isTodoPendingLikeStatus } from './todoPendingCount';

describe('todoPendingCount', () => {
  it('treats pending-like statuses as unresolved', () => {
    expect(isTodoPendingLikeStatus('pending')).toBe(true);
    expect(isTodoPendingLikeStatus('in_progress')).toBe(true);
    expect(isTodoPendingLikeStatus('processing')).toBe(true);
    expect(isTodoPendingLikeStatus('completed')).toBe(false);
  });

  it('prefers item statuses over stale summary counters', () => {
    expect(
      deriveQueuedTodoPendingCount({
        items: [{ status: 'completed' }, { status: 'completed' }, { status: 'completed' }],
        pendingCount: 3,
        summary: { pending: 3, inProgress: 0 },
      })
    ).toBe(0);
  });

  it('counts unresolved items when provided', () => {
    expect(
      deriveQueuedTodoPendingCount({
        items: [
          { status: 'pending' },
          { status: 'in_progress' },
          { status: 'processing' },
          { status: 'completed' },
        ],
      })
    ).toBe(3);
  });

  it('falls back to summary/top-level pending when items are unavailable', () => {
    expect(
      deriveQueuedTodoPendingCount({
        items: [],
        summary: { pending: 1, inProgress: 2 },
      })
    ).toBe(3);
    expect(
      deriveQueuedTodoPendingCount({
        items: null,
        pendingCount: 2,
        summary: null,
      })
    ).toBe(2);
  });
});
