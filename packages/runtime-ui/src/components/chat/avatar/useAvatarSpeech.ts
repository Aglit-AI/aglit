import { useEffect, useState } from 'react';
import { mouthEnvelope, type AvatarSpeech } from './avatarPresentation';
/** Presentation only: no microphone, playback, thread or provider ownership. */
export function useAvatarSpeech(speaking: boolean, level: number | null): AvatarSpeech {
  const [mouth, setMouth] = useState(0);
  useEffect(() => {
    if (!speaking) { setMouth(0); return; }
    let frame = 0;
    const tick = (time: number) => { setMouth(mouthEnvelope(speaking, level, time / 1000)); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [speaking, level]);
  return { speaking, level, mouth };
}
