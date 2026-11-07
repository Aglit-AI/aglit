/** Device-only desktop streams use device-frame admission, never a synthetic chat asset. */
export function deviceDesktopPreviewSource(deviceId: string | null | undefined, sessionId: string, desktop: boolean, sources: (string | null | undefined)[]): string | null {
  if (!deviceId) return null;
  const ownLegacyFrame = sources.some(src => {
    if (!src) return false;
    try { return new URL(src, 'https://aglit.app').pathname.includes('/session-assets/sessions/stream-only-' + deviceId + '/desktop/'); }
    catch { return false; }
  });
  if (!(desktop && sessionId === 'stream-only-' + deviceId) && !ownLegacyFrame) return null;
  return '/session-assets/sessions/device-latest-frame/desktop/latest.png?' + new URLSearchParams({ deviceId, captureMode: 'cached' }).toString();
}
