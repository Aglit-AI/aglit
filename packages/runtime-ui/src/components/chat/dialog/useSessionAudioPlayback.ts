import { useCallback, useEffect, useRef, useState } from 'react';

// Every environment's app scheme (aglit-ai, aglit-ai-dev, aglit-ai-staging, …).
const SESSION_ASSET_SCHEME_PATTERN = /^aglit-ai(?:-[a-z]+)?:\/\/session\//;

export interface SessionAudioPlayback {
  id: string;
  src: string;
  title: string;
}

/** Live requests only: persisted file previews never start playback on hydration. */
export function useSessionAudioPlayback({ sessionId, enabled }: {
  sessionId: string | null;
  enabled: boolean;
}) {
  const [audioPlayback, setAudioPlayback] = useState<SessionAudioPlayback | null>(null);
  const seen = useRef(new Set<string>());

  useEffect(() => {
    setAudioPlayback(null);
    seen.current.clear();
  }, [sessionId, enabled]);

  const handleAudioPlaybackEvent = useCallback((event: Record<string, unknown>, trackedSessionId: string) => {
    if (!enabled || !sessionId || trackedSessionId !== sessionId ||
        event.type !== 'play_media' || event.mediaType !== 'audio') return;
    const src = event.sessionAssetUri;
    if (typeof src !== 'string' || !(
      src.startsWith('/session-assets/') ||
      SESSION_ASSET_SCHEME_PATTERN.test(src)
    )) return;
    const id = typeof event.playbackId === 'string' ? event.playbackId : src;
    if (seen.current.has(id)) return;
    seen.current.add(id);
    if (seen.current.size > 32) seen.current.delete(seen.current.values().next().value!);
    setAudioPlayback({
      id,
      src,
      title: typeof event.title === 'string' ? event.title : 'Audio',
    });
  }, [enabled, sessionId]);

  const dismissAudioPlayback = useCallback(() => setAudioPlayback(null), []);
  return { audioPlayback, handleAudioPlaybackEvent, dismissAudioPlayback };
}
