import {
  getPersistedLastLiveStreamId,
  persistLastLiveStreamId,
  resolveOpenStreamState,
  resolvePendingStreamActivation,
} from './useLiveStreamUIHelpers';

describe('useLiveStreamUI helper logic', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('queues stream IDs when stream is not yet available', () => {
    const result = resolveOpenStreamState('stream-pending', []);
    expect(result.activeStreamId).toBeNull();
    expect(result.pendingStreamId).toBe('stream-pending');
  });

  it('opens stream IDs immediately when already available', () => {
    const result = resolveOpenStreamState('stream-ready', [{ streamId: 'stream-ready' }] as any);
    expect(result.activeStreamId).toBe('stream-ready');
    expect(result.pendingStreamId).toBeNull();
  });

  it('activates pending stream only after hydration', () => {
    expect(resolvePendingStreamActivation('stream-1', [])).toBeNull();
    expect(resolvePendingStreamActivation('stream-1', [{ streamId: 'stream-1' }] as any)).toBe(
      'stream-1'
    );
  });

  it('persists and restores the last opened stream per session', () => {
    persistLastLiveStreamId('session-123', 'desktop-1');
    expect(getPersistedLastLiveStreamId('session-123')).toBe('desktop-1');
    expect(getPersistedLastLiveStreamId('session-456')).toBeNull();
  });
});
