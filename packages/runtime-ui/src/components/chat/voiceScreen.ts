// Sample the already-shared video track, never open a capture device here.
export async function readVoiceScreen(stream: MediaStream, current: () => boolean): Promise<string[]> {
  const track = stream.getVideoTracks()[0];
  if (!track || !current()) return [];
  const Capture = (window as unknown as {
    ImageCapture?: new (track: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> };
  }).ImageCapture;
  if (!Capture) return [];
  const capture = new Capture(track);
  const canvas = document.createElement('canvas');
  const frames: string[] = [];
  const live = () => current() && track.readyState === 'live' && !track.muted &&
    track.enabled && stream.getVideoTracks().includes(track);
  for (let i = 0; i < 2; i++) {
    if (i) await new Promise(resolve => setTimeout(resolve, 350));
    if (!live()) return [];
    const bitmap = await capture.grabFrame();
    try {
      if (!live()) return [];
      const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) return [];
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL('image/jpeg', 0.78);
      if (url.length <= 400000 && frames[0] !== url) frames.push(url);
    } finally { bitmap.close(); }
  }
  return frames;
}
