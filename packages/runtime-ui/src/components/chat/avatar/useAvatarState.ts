import { useEffect, useState } from 'react';
import type { AvatarState } from './avatarPresentation';

/** Recognition is brief; thinking is periodic and exists only during actual work. */
export function useAvatarState({ speaking, listening, processing, inputActivityAt, reducedMotion }: {
  speaking: boolean; listening: boolean; processing: boolean; inputActivityAt?: number; reducedMotion: boolean;
}): AvatarState {
  const [recentInput, setRecentInput] = useState(false);
  const [hearing, setHearing] = useState(listening);
  // Microphone level crosses its threshold between syllables. Hold the pose
  // briefly instead of swapping the whole portrait on every level event.
  useEffect(() => {
    if (listening) { setHearing(true); return; }
    const timer = setTimeout(() => setHearing(false), 450);
    return () => clearTimeout(timer);
  }, [listening]);
  const [thinking, setThinking] = useState(false);
  const [looking, setLooking] = useState(false);
  useEffect(() => {
    const remaining = (inputActivityAt ?? 0) + 1800 - Date.now();
    setRecentInput(remaining > 0);
    if (remaining <= 0) return;
    const timer = setTimeout(() => setRecentInput(false), remaining);
    return () => clearTimeout(timer);
  }, [inputActivityAt]);
  useEffect(() => {
    setThinking(false);
    if (!processing || speaking || listening || reducedMotion) return;
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    const show = () => {
      if (disposed) return;
      setThinking(true);
      timer = setTimeout(() => { setThinking(false); timer = setTimeout(show, 4800); }, 1400);
    };
    timer = setTimeout(show, 900);
    return () => { disposed = true; clearTimeout(timer); };
  }, [processing, speaking, listening, reducedMotion]);
  useEffect(() => {
    setLooking(false);
    if (processing || speaking || listening || recentInput || reducedMotion) return;
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    const show = () => {
      if (disposed) return;
      setLooking(true);
      timer = setTimeout(() => { setLooking(false); timer = setTimeout(show, 11000); }, 1000);
    };
    timer = setTimeout(show, 11000);
    return () => { disposed = true; clearTimeout(timer); };
  }, [processing, speaking, listening, recentInput, reducedMotion]);
  // Output takes precedence over an open microphone and uses its original mouth.
  if (speaking) return 'idle';
  if (hearing || recentInput) return 'listening';
  if (processing) return thinking && !reducedMotion ? 'thinking' : 'idle';
  return looking && !reducedMotion ? 'looking' : 'idle';
}

export function actionAvatarState(name?: string | null): AvatarState | undefined {
  switch (name?.trim().toLowerCase()) {
    case 'happy': case 'smile': case 'smiling': return 'happy';
    case 'frown': case 'frowning': case 'sad': return 'frowning';
    case 'surprise': case 'surprised': return 'surprised';
    default: return undefined;
  }
}
