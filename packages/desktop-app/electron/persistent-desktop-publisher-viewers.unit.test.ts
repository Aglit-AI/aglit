import {
  isPersistentPublisherScopeExpired,
  selectPersistentPublisherViewersToKeep,
} from './persistent-desktop-publisher-viewers';

describe('selectPersistentPublisherViewersToKeep', () => {
  it('keeps every requested viewer that discovery still lists', () => {
    expect(
      selectPersistentPublisherViewersToKeep({
        requestedViewerSessionIds: ['viewer-a', 'viewer-b'],
        discoveredViewerSessionIds: ['viewer-a', 'viewer-b', 'stale-historical'],
        openInputViewerSessionIds: ['viewer-a'],
      })
    ).toEqual(new Set(['viewer-a', 'viewer-b']));
  });

  it('keeps a requested viewer whose DataChannel is still open when discovery omits it', () => {
    expect(
      selectPersistentPublisherViewersToKeep({
        requestedViewerSessionIds: ['viewer-a', 'viewer-b'],
        discoveredViewerSessionIds: ['viewer-b'],
        openInputViewerSessionIds: ['viewer-a'],
      })
    ).toEqual(new Set(['viewer-a', 'viewer-b']));
  });

  it('drops a requested viewer that is neither discovered nor open', () => {
    expect(
      selectPersistentPublisherViewersToKeep({
        requestedViewerSessionIds: ['viewer-a', 'viewer-gone'],
        discoveredViewerSessionIds: ['viewer-a'],
        openInputViewerSessionIds: ['viewer-a'],
      })
    ).toEqual(new Set(['viewer-a']));
  });

  it('keeps a requested viewer that is still attaching', () => {
    expect(
      selectPersistentPublisherViewersToKeep({
        requestedViewerSessionIds: ['viewer-a', 'viewer-b'],
        discoveredViewerSessionIds: ['viewer-a'],
        openInputViewerSessionIds: ['viewer-a'],
        pendingViewerSessionIds: ['viewer-b'],
      })
    ).toEqual(new Set(['viewer-a', 'viewer-b']));
  });

  it('never attaches historical viewers that were not orchestrated', () => {
    expect(
      selectPersistentPublisherViewersToKeep({
        requestedViewerSessionIds: ['viewer-a'],
        discoveredViewerSessionIds: ['viewer-a', 'historical-b'],
        openInputViewerSessionIds: [],
      })
    ).toEqual(new Set(['viewer-a']));
  });

  it('keeps hello-attached shared-channel viewers when stream-only orchestration requested none', () => {
    expect(
      selectPersistentPublisherViewersToKeep({
        requestedViewerSessionIds: [],
        discoveredViewerSessionIds: ['historical-b'],
        openInputViewerSessionIds: ['hello-viewer'],
      })
    ).toEqual(new Set(['hello-viewer']));
  });

  it('preserves twelve unchanged viewers across discovery and removes only the departed viewer', () => {
    const requested = Array.from({ length: 12 }, (_, index) => `viewer-${index + 1}`);
    const firstPass = selectPersistentPublisherViewersToKeep({
      requestedViewerSessionIds: requested,
      discoveredViewerSessionIds: requested,
      openInputViewerSessionIds: requested,
    });
    const secondPass = selectPersistentPublisherViewersToKeep({
      requestedViewerSessionIds: requested,
      discoveredViewerSessionIds: requested,
      openInputViewerSessionIds: firstPass,
    });
    expect(secondPass).toEqual(new Set(requested));

    const remaining = requested.slice(1);
    expect(
      selectPersistentPublisherViewersToKeep({
        requestedViewerSessionIds: requested,
        discoveredViewerSessionIds: remaining,
        openInputViewerSessionIds: remaining,
      })
    ).toEqual(new Set(remaining));
  });
});

describe('isPersistentPublisherScopeExpired', () => {
  it('keeps fresh scopes and expires only timestamps older than the cutoff', () => {
    expect(isPersistentPublisherScopeExpired(10_000, 9_000)).toBe(false);
    expect(isPersistentPublisherScopeExpired(9_000, 9_000)).toBe(false);
    expect(isPersistentPublisherScopeExpired(8_999, 9_000)).toBe(true);
    expect(isPersistentPublisherScopeExpired(undefined, 9_000)).toBe(true);
  });

  it('keeps the publisher scope warm while a shared-channel viewer is live', () => {
    expect(isPersistentPublisherScopeExpired(8_999, 9_000, 1)).toBe(false);
  });
});

test('retains a requested channel that attaches while discovery is in flight', () => {
  expect(
    selectPersistentPublisherViewersToKeep({
      requestedViewerSessionIds: ['new-viewer'],
      discoveredViewerSessionIds: [],
      openInputViewerSessionIds: [],
      pendingViewerSessionIds: [],
      attachedInputViewerSessionIds: ['new-viewer', 'unrequested-history'],
    })
  ).toEqual(new Set(['new-viewer']));
});
test('does not retain the departed channel after its attachment is removed', () => {
  expect(
    selectPersistentPublisherViewersToKeep({
      requestedViewerSessionIds: ['departed'],
      discoveredViewerSessionIds: [],
      openInputViewerSessionIds: [],
      attachedInputViewerSessionIds: [],
    })
  ).toEqual(new Set());
});
