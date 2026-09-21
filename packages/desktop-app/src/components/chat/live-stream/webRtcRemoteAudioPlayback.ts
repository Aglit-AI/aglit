export const attachRemoteAudioTrack = ({
  audio,
  onPlayError,
  streams,
  track,
}: {
  audio: HTMLAudioElement;
  onPlayError?: (error: unknown) => void;
  streams: readonly MediaStream[];
  track: MediaStreamTrack;
}): MediaStream => {
  const stream = streams[0] ?? new MediaStream([track]);
  audio.autoplay = true;
  audio.muted = false;
  audio.volume = 1;
  audio.srcObject = stream;
  try {
    void audio.play().catch(error => onPlayError?.(error));
  } catch (error) {
    onPlayError?.(error);
  }
  return stream;
};

export const stopRemoteAudioPlayback = (audio: HTMLAudioElement | null): void => {
  if (!audio) {
    return;
  }
  try {
    audio.pause();
  } catch {
    // Ignore media-element cleanup races.
  }
  audio.srcObject = null;
};
