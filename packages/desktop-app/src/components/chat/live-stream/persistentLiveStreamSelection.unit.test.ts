import type { LiveStream } from '@aglit-ai/types';

import {
  ensurePersistentMiniStreamDestination,
  resolvePersistentLiveStreamSelection,
} from './persistentLiveStreamSelection';

const stream = {
  streamId: 'desktop-1',
  sessionId: 'session-1',
  appId: 'desktop',
  status: 'running',
  frames: [],
} as unknown as LiveStream;

describe('resolvePersistentLiveStreamSelection', () => {
  it('retains an available stream while the replacement presentation target mounts', () => {
    const refreshedStream = { ...stream, updatedAt: Date.now() } as LiveStream;

    expect(
      resolvePersistentLiveStreamSelection({
        resolvedStream: null,
        retainedStream: stream,
        availableStreams: [refreshedStream],
        retainAcrossPresentationChange: true,
        fallbackSessionId: 'session-1',
      })
    ).toBe(refreshedStream);
  });

  it('keeps the last live object when selection clears during a presentation change', () => {
    expect(
      resolvePersistentLiveStreamSelection({
        resolvedStream: null,
        retainedStream: stream,
        availableStreams: [],
        retainAcrossPresentationChange: true,
      })
    ).toBe(stream);
    expect(
      resolvePersistentLiveStreamSelection({
        resolvedStream: null,
        retainedStream: stream,
        availableStreams: [{ ...stream, status: 'stopped' } as LiveStream],
        retainAcrossPresentationChange: true,
      })
    ).toBe(stream);
  });

  it('keeps the retained stream when presentation-derived selection points elsewhere', () => {
    const otherStream = { ...stream, streamId: 'desktop-2' } as LiveStream;

    expect(
      resolvePersistentLiveStreamSelection({
        resolvedStream: otherStream,
        retainedStream: stream,
        availableStreams: [stream, otherStream],
        retainAcrossPresentationChange: true,
      })
    ).toBe(stream);
  });

  it('restores the selected stream in a replacement presentation instance', () => {
    const selectionKey = 'device-1:workspace-1';
    expect(
      resolvePersistentLiveStreamSelection({
        resolvedStream: stream,
        retainedStream: null,
        availableStreams: [stream],
        retainAcrossPresentationChange: true,
        selectionKey,
      })
    ).toBe(stream);

    expect(
      resolvePersistentLiveStreamSelection({
        resolvedStream: null,
        retainedStream: null,
        availableStreams: [],
        retainAcrossPresentationChange: true,
        selectionKey,
      })
    ).toBe(stream);
  });

  it('does not retain an ended stream or retain outside a presentation handoff', () => {
    expect(
      resolvePersistentLiveStreamSelection({
        resolvedStream: null,
        retainedStream: { ...stream, status: 'stopped' } as LiveStream,
        availableStreams: [],
        retainAcrossPresentationChange: true,
      })
    ).toBeNull();
    expect(
      resolvePersistentLiveStreamSelection({
        resolvedStream: null,
        retainedStream: stream,
        availableStreams: [stream],
        retainAcrossPresentationChange: false,
      })
    ).toBeNull();
  });
});

describe('ensurePersistentMiniStreamDestination', () => {
  it('adds only the selected desktop stream when compact filtering omitted it', () => {
    const terminal = { ...stream, streamId: 'terminal-1', appId: 'terminal' } as LiveStream;
    expect(
      ensurePersistentMiniStreamDestination({
        streams: [terminal],
        selectedStream: stream,
        enabled: true,
      })
    ).toEqual([stream, terminal]);
  });

  it('preserves the existing list when the selected stream already has a destination', () => {
    const streams = [stream];
    expect(
      ensurePersistentMiniStreamDestination({
        streams,
        selectedStream: stream,
        enabled: true,
      })
    ).toBe(streams);
  });
});
