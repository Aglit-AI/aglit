import { useEffect, useRef, useState } from 'react';
import { mouthEnvelope, smoothMouthOpening, type AvatarSpeech } from './avatarPresentation';
/** Presentation only: output-driven articulation, never microphone or another audio loop. */
export function useAvatarSpeech(speaking: boolean, level: number | null): AvatarSpeech {
  const [mouth, setMouth] = useState(0);
  const amplitude = useRef(level); amplitude.current = level;
  const opening = useRef(0);
  useEffect(() => {
    if (!speaking) { opening.current = 0; setMouth(0); return; }
    let frame = 0;
    let previous: number | null = null;
    const tick = (time: number) => {
      const target = mouthEnvelope(true, amplitude.current, time / 1000);
      opening.current = smoothMouthOpening(opening.current, target, previous === null ? 1 / 60 : (time - previous) / 1000);
      previous = time;
      setMouth(opening.current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [speaking]);
  return { speaking, level, mouth: speaking ? mouth : 0 };
}
