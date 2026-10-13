/** Private WebView/native boundary. Claimed scope never replaces native authentication. */
export const NATIVE_WEB_AUTHN_LIMIT = 128 * 1024;
export type NativeWebAuthnMessage = {
  type: 'nativeWebAuthn'; id: string; scopeId: string;
  operation: 'capability' | 'cancel' | 'create' | 'get';
  origin?: string; optionsJson?: string;
};
export function parseNativeWebAuthnMessage(value: unknown): NativeWebAuthnMessage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const x = value as Record<string, unknown>;
  if (Object.keys(x).some(key => !['type','id','scopeId','operation','origin','optionsJson'].includes(key)) ||
      x.type !== 'nativeWebAuthn' || typeof x.id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(x.id) ||
      typeof x.scopeId !== 'string' || !x.scopeId || x.scopeId.length > 512 ||
      !['capability','cancel','create','get'].includes(String(x.operation))) return null;
  if (x.operation === 'capability' || x.operation === 'cancel') {
    return x.origin === undefined && x.optionsJson === undefined ? x as NativeWebAuthnMessage : null;
  }
  if (typeof x.origin !== 'string' || x.origin.length > 2048 || typeof x.optionsJson !== 'string' ||
      x.optionsJson.length > NATIVE_WEB_AUTHN_LIMIT || new TextEncoder().encode(x.optionsJson).length > NATIVE_WEB_AUTHN_LIMIT) return null;
  try {
    const u = new URL(x.origin);
    const options = JSON.parse(x.optionsJson);
    const override = options?.extensions?.remoteDesktopClientOverride;
    if (u.protocol !== 'https:' || u.origin !== x.origin || u.username || u.password ||
        !options || typeof options !== 'object' || Array.isArray(options) ||
        override?.origin !== x.origin || typeof override?.sameOriginWithAncestors !== 'boolean' ||
        typeof options.challenge !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(options.challenge)) return null;
    return x as NativeWebAuthnMessage;
  } catch { return null; }
}
