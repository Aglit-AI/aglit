/** A missing or initializing native vault never authorizes browser-private-key fallback. */
export function isNativeCryptoContext(): boolean {
  if (typeof window === 'undefined') return false;
  const value = window as any;
  return (
    typeof value.ReactNativeWebView?.postMessage === 'function' ||
    typeof value.__AGLIT_MOBILE_CRYPTO_REQUEST__ === 'function' ||
    value.__AGLIT_MOBILE_CLIENT__ === true ||
    value.__AGLIT_MOBILE_BRIDGE_READY__ === true ||
    !!value.__AGLIT_RESTORED_ENCRYPTION_KEYS__ ||
    !!value.__AGLIT_RESTORED_SIGNING_KEYS__
  );
}
export function requireBrowserKeyGeneration(): void {
  if (isNativeCryptoContext())
    throw Object.assign(new Error('Native client keys must remain in the native vault'), {
      code: 'no_encryption_key',
    });
}
