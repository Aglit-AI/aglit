import type { WebAuthnHostMessage } from '../../../../../desktop-app/shared/auth/desktop-webauthn-protocol';

export const WEB_AUTHN_OPERATION_TIMEOUT_MS = 120_000;

type CredentialJsonApi = {
  parseCreationOptionsFromJSON(value: Record<string, unknown>): PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON(value: Record<string, unknown>): PublicKeyCredentialRequestOptions;
  prototype: { toJSON?: () => unknown };
};

export type DesktopWebAuthnRequest = {
  requestId: number;
  operation: 'create' | 'get';
  origin: string;
  timeoutMs: number;
  options: Record<string, unknown>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

type NativeCredentialApi = {
  version: 1;
  capability: { available: boolean; isUvpaa: boolean; reason?: string };
  perform(request: DesktopWebAuthnRequest, signal: AbortSignal): Promise<string>;
  refreshCapability?(): void;
};
const nativeApi = (): NativeCredentialApi | null => {
  if (typeof window === 'undefined') return null;
  const candidate = (window as unknown as { __AGLIT_NATIVE_WEB_AUTHN__?: NativeCredentialApi }).__AGLIT_NATIVE_WEB_AUTHN__;
  return candidate?.version === 1 && typeof candidate.perform === 'function' ? candidate : null;
};
export const hasNativeWebAuthnProvider = (): boolean => nativeApi() !== null;
export const WEB_AUTHN_APP_GUIDANCE =
  'Security-key forwarding is not supported by this browser configuration. Install the Aglit desktop app or use the Aglit mobile app with a supported security key.';
export const desktopWebAuthnIsUvpaa = (): Promise<boolean> => {
  const native = nativeApi();
  if (native) return Promise.resolve(native.capability.available && native.capability.isUvpaa);
  return typeof PublicKeyCredential !== 'undefined' && typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function'
    ? PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable() : Promise.resolve(false);
};

export const getDesktopWebAuthnUnavailableReason = (): string | null => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return WEB_AUTHN_APP_GUIDANCE;
  }
  const native = nativeApi();
  if (native) { native.refreshCapability?.(); return native.capability.available ? null : native.capability.reason || 'Native credential forwarding is unavailable.'; }
  const ua = navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIos || !/Chrome\//.test(ua) || /Electron\//.test(ua)) {
    return WEB_AUTHN_APP_GUIDANCE;
  }
  if (!window.isSecureContext || window.location.protocol !== 'https:') {
    return 'Open the desktop stream over HTTPS to use passkey forwarding.';
  }
  const api = window.PublicKeyCredential as unknown as Partial<CredentialJsonApi> | undefined;
  if (
    typeof api?.parseCreationOptionsFromJSON !== 'function' ||
    typeof api?.parseRequestOptionsFromJSON !== 'function' ||
    typeof api?.prototype?.toJSON !== 'function' ||
    typeof navigator.credentials?.create !== 'function' ||
    typeof navigator.credentials?.get !== 'function'
  ) {
    return WEB_AUTHN_APP_GUIDANCE;
  }
  // Browser policy authorization cannot be queried from this page.
  return null;
};

export const readDesktopWebAuthnRequest = (
  message: Extract<WebAuthnHostMessage, { type: 'request' }>
): DesktopWebAuthnRequest => {
  const options: unknown = JSON.parse(message.requestDetailsJson);
  const extensions = isRecord(options) ? options.extensions : null;
  const override = isRecord(extensions) ? extensions.remoteDesktopClientOverride : null;
  if (
    !isRecord(options) ||
    !isRecord(override) ||
    typeof override.origin !== 'string' ||
    typeof override.sameOriginWithAncestors !== 'boolean'
  ) {
    throw new DOMException('The remote website origin is missing.', 'SecurityError');
  }
  const origin = new URL(override.origin);
  if (
    origin.protocol !== 'https:' ||
    origin.origin !== override.origin ||
    origin.username || origin.password ||
    override.origin.length > 2048
  ) {
    throw new DOMException('The remote website must provide an exact HTTPS origin.', 'SecurityError');
  }
  const timeoutMs = typeof options.timeout === 'number' && Number.isFinite(options.timeout)
    ? Math.min(WEB_AUTHN_OPERATION_TIMEOUT_MS, Math.max(1, options.timeout))
    : WEB_AUTHN_OPERATION_TIMEOUT_MS;
  return {
    requestId: message.requestId,
    operation: message.operation,
    origin: override.origin,
    timeoutMs,
    options,
  };
};

/** Forward a real website challenge; the browser/provider owns credential approval. */
export const performDesktopWebAuthnRequest = (
  request: DesktopWebAuthnRequest,
  signal: AbortSignal
): Promise<Credential | string | null> => {
  const native = nativeApi();
  if (native) {
    if (!native.capability.available) return Promise.reject(new DOMException(native.capability.reason, 'NotSupportedError'));
    return native.perform(request, signal);
  }
  const api = window.PublicKeyCredential as unknown as CredentialJsonApi;
  const json = request.options;
  const extensions = json.extensions as Record<string, unknown>;
  if (request.operation === 'create') {
    const publicKey = api.parseCreationOptionsFromJSON(json);
    return navigator.credentials.create({
      signal,
      publicKey: {
        ...publicKey,
        timeout: request.timeoutMs,
        extensions: {
          ...publicKey.extensions,
          remoteDesktopClientOverride: extensions.remoteDesktopClientOverride,
        } as AuthenticationExtensionsClientInputs,
      },
    });
  }
  const publicKey = api.parseRequestOptionsFromJSON(json);
  return navigator.credentials.get({
    signal,
    publicKey: {
      ...publicKey,
      timeout: request.timeoutMs,
      extensions: {
        ...publicKey.extensions,
        remoteDesktopClientOverride: extensions.remoteDesktopClientOverride,
      } as AuthenticationExtensionsClientInputs,
    },
  });
};

export const serializeDesktopWebAuthnCredential = (
  credential: Credential | string | null,
  request: DesktopWebAuthnRequest
): string => {
  let responseJson: string;
  let clientDataBytes: Uint8Array;
  if (typeof credential === 'string') {
    if (credential.length > 256 * 1024) throw new DOMException('Credential response is too large.', 'DataError');
    const response = JSON.parse(credential);
    if (!isRecord(response) || response.type !== 'public-key' || !isRecord(response.response) ||
        typeof response.id !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(response.id) ||
        typeof response.rawId !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(response.rawId) ||
        typeof response.response.clientDataJSON !== 'string' ||
        !/^[A-Za-z0-9_-]+={0,2}$/.test(response.response.clientDataJSON)) {
      throw new DOMException('Invalid native credential response.', 'DataError');
    }
    const encoded = response.response.clientDataJSON.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '='));
    clientDataBytes = Uint8Array.from(decoded, value => value.charCodeAt(0));
    responseJson = credential;
  } else {
    if (typeof PublicKeyCredential === 'undefined' || !(credential instanceof PublicKeyCredential)) {
      throw new DOMException('No passkey or security key response was returned.', 'NotAllowedError');
    }
    clientDataBytes = new Uint8Array(credential.response.clientDataJSON);
    responseJson = JSON.stringify((credential as PublicKeyCredential & { toJSON: () => unknown }).toJSON());
  }
  const clientData: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(clientDataBytes));
  const extensions = request.options.extensions as Record<string, unknown>;
  const override = extensions.remoteDesktopClientOverride as {
    origin: string;
    sameOriginWithAncestors: boolean;
  };
  const normalizeChallenge = (value: unknown): string | null =>
    typeof value === 'string' && /^[A-Za-z0-9_-]+={0,2}$/.test(value)
      ? value.replace(/=+$/, '')
      : null;
  const expectedChallenge = normalizeChallenge(request.options.challenge);
  if (
    !isRecord(clientData) ||
    clientData.origin !== request.origin ||
    clientData.type !== `webauthn.${request.operation}` ||
    expectedChallenge === null ||
    normalizeChallenge(clientData.challenge) !== expectedChallenge ||
    (clientData.crossOrigin === true) !== !override.sameOriginWithAncestors
  ) {
    throw new DOMException(
      'The browser did not preserve the remote website identity. Check its WebAuthn remote desktop policy.',
      'SecurityError'
    );
  }
  return responseJson;
};
