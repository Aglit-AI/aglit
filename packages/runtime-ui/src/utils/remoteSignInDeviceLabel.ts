export function remoteSignInDeviceLabelHeaders(): Record<string, string> {
  const mobile = typeof window !== 'undefined' &&
    (window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__ === true;
  return mobile ? { 'X-Aglit-Device-Label': 'Aglit Mobile' } : {};
}
