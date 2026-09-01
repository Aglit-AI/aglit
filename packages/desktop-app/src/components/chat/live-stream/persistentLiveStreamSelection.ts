import type { LiveStream } from '@aglit-ai/types';

import { canRenderInLiveStreamSurface } from './liveStreamSurfaceEligibility';

type PersistentLiveStreamSelectionInput = {
  resolvedStream: LiveStream | null;
  retainedStream: LiveStream | null;
  availableStreams: readonly LiveStream[];
  retainAcrossPresentationChange: boolean;
  fallbackSessionId?: string | null;
  selectionKey?: string | null;
};

const retainedSelections = new Map<string, LiveStream>();

export const resolvePersistentLiveStreamSelection = ({
  resolvedStream,
  retainedStream,
  availableStreams,
  retainAcrossPresentationChange,
  fallbackSessionId = null,
  selectionKey = null,
}: PersistentLiveStreamSelectionInput): LiveStream | null => {
  const normalizedSelectionKey = selectionKey?.trim() || null;
  const crossPresentationStream =
    retainedStream ?? (normalizedSelectionKey ? retainedSelections.get(normalizedSelectionKey) : null);
  if (retainAcrossPresentationChange && crossPresentationStream) {
    const retainedSessionId = crossPresentationStream.sessionId ?? fallbackSessionId;
    const refreshedStream =
      availableStreams.find(
        stream =>
          stream.streamId === crossPresentationStream.streamId &&
          (stream.sessionId ?? fallbackSessionId) === retainedSessionId
      ) ?? null;
    if (canRenderInLiveStreamSurface(refreshedStream)) {
      if (normalizedSelectionKey) retainedSelections.set(normalizedSelectionKey, refreshedStream);
      return refreshedStream;
    }
    if (canRenderInLiveStreamSurface(crossPresentationStream)) {
      return crossPresentationStream;
    }
  }
  if (retainAcrossPresentationChange && normalizedSelectionKey && resolvedStream) {
    retainedSelections.set(normalizedSelectionKey, resolvedStream);
  }
  return resolvedStream;
};

export const ensurePersistentMiniStreamDestination = ({
  streams,
  selectedStream,
  enabled,
}: {
  streams: readonly LiveStream[];
  selectedStream: LiveStream | null;
  enabled: boolean;
}): readonly LiveStream[] => {
  if (!enabled || !canRenderInLiveStreamSurface(selectedStream)) {
    return streams;
  }
  const alreadyIncluded = streams.some(
    stream =>
      stream.streamId === selectedStream.streamId &&
      (!stream.sessionId ||
        !selectedStream.sessionId ||
        stream.sessionId === selectedStream.sessionId)
  );
  return alreadyIncluded ? streams : [selectedStream, ...streams];
};
