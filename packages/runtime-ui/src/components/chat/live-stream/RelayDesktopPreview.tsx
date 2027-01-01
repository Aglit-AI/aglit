import { useEffect, useState } from 'react';
import { fetchDeviceScopedMedia } from '../../shared/secureMediaTransport';

// Only mounted for an admitted watch-only primary desktop. Use the encrypted
// asset reader, with one small capture at a time and no persistent image cache.
export function RelayDesktopPreview({ deviceId }: { deviceId: string }) {
  const [frame, setFrame] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    const path = '/session-assets/sessions/device-latest-frame/desktop/latest.png?' +
      new URLSearchParams({ deviceId, captureMode: 'live' });
    let active = true;
    let controller: AbortController;
    let timer: number;
    let failures = 0;
    let current: string | undefined;
    async function refresh() {
      controller = new AbortController();
      const { signal } = controller;
      const deadline = window.setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetchDeviceScopedMedia(path, deviceId, {}, signal);
        if (!response?.ok || response.headers.get('X-Aglit-Device-Latest-Frame')?.startsWith('persisted')) {
          throw new Error('No fresh preview');
        }
        const image = await response.blob();
        if (!active) return;
        if (signal.aborted) throw new Error('Preview timed out');
        if (!image.size || image.type !== 'image/png') throw new Error('Invalid preview');
        const previous = current;
        current = URL.createObjectURL(image);
        setFrame(current);
        if (previous) URL.revokeObjectURL(previous);
        failures = 0;
        setWaiting(false);
      } catch {
        if (!active) return;
        if (current) URL.revokeObjectURL(current);
        current = undefined;
        setFrame(undefined);
        setWaiting(true);
        failures = Math.min(4, failures + 1);
      } finally {
        window.clearTimeout(deadline);
      }
      timer = window.setTimeout(refresh, 1500 * 2 ** failures);
    }
    void refresh();
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
      if (current) URL.revokeObjectURL(current);
    };
  }, [deviceId]);
  return (
    <div className="relative flex h-full min-h-0 w-full flex-1 items-center justify-center bg-black text-xs text-white">
      {frame && <img src={frame} draggable={false} className="absolute inset-0 h-full w-full object-contain" alt="Desktop preview" />}
      <span role="status" className={frame ? 'absolute bottom-2 left-2 rounded bg-black/75 px-2 py-1' : ''}>
        {frame ? 'Relay preview · View only' : waiting ? 'Preview unavailable. Retrying…' : 'Connecting to relay preview…'}
      </span>
    </div>
  );
}
