// Display context only. The computer independently verifies the account and keys.
export function isConsoleViewerRequest(): boolean {
  return typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('desktopFullscreen') === '1';
}

export function requestReference(challengeId: string): string {
  return challengeId.slice(0, 8).toUpperCase();
}

export function remoteSignInDeviceLabelHeaders(): Record<string, string> {
  const mobile = typeof window !== 'undefined' &&
    (window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__ === true;
  if (mobile) return { 'X-Aglit-Device-Label': 'Aglit Mobile' };
  return isConsoleViewerRequest() ? { 'X-Aglit-Device-Label': 'Console viewer' } : {};
}
