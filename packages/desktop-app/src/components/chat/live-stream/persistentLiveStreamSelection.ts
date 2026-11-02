import type { LiveStream } from '@aglit-ai/types';

import { canRenderInLiveStreamSurface } from './liveStreamSurfaceEligibility';

type PersistentLiveStreamSelectionInput = {
  resolvedStream: LiveStream | null;
  retainedStream: LiveStream | null;
  availableStreams: readonly LiveStream[];
  retainAcrossPresentationChange: boolean;
  fallbackSessionId?: string | null;
};

export const resolvePersistentLiveStreamSelection = ({
  resolvedStream,
  retainedStream,
  availableStreams,
  retainAcrossPresentationChange,
  fallbackSessionId = null,
}: PersistentLiveStreamSelectionInput): LiveStream | null => {
  if (resolvedStream) {
    return resolvedStream;
  }
  if (retainAcrossPresentationChange && retainedStream) {
    const retainedSessionId = retainedStream.sessionId ?? fallbackSessionId;
    const refreshedStream =
      availableStreams.find(
        stream =>
          stream.streamId === retainedStream.streamId &&
          (stream.sessionId ?? fallbackSessionId) === retainedSessionId
      ) ?? null;
    if (canRenderInLiveStreamSurface(refreshedStream)) {
      return refreshedStream;
    }
    if (canRenderInLiveStreamSurface(retainedStream)) {
      return retainedStream;
    }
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
