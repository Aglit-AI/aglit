type TouchIdResult = {
  success: boolean;
  supported: boolean;
  error?: string;
};

const TOUCH_ID_CHANNEL = 'app:require-touch-id';
const TOUCH_ID_REQUIREMENT_OPT_IN_KEY = 'aglit.touchId.requirementEnabled';
const WEBAUTHN_CREDENTIAL_ID_KEY = 'aglit.webauthn.platformCredentialId';
const WINDOWS_HELLO_AVAILABILITY_TTL_MS = 5 * 60_000;

let cachedCredentialId: ArrayBuffer | null | undefined;
let cachedWindowsHelloAvailability:
  | {
      value: boolean;
      expiresAt: number;
    }
  | undefined;

const isMobileEmbedClient = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const win = window as any;
  if (win.__AGLIT_MOBILE_CLIENT__ === true) {
    return true;
  }
  if (typeof win.ReactNativeWebView?.postMessage === 'function') {
    return true;
  }
  if (typeof win.__AGLIT_MOBILE_SIGN_REQUEST__ === 'function') {
    return true;
  }
  return false;
};

const isMacPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const platform = navigator.platform?.toLowerCase() ?? '';
  const userAgent = navigator.userAgent?.toLowerCase() ?? '';
  return platform.includes('mac') || userAgent.includes('mac');
};

const isWindowsPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const platform = navigator.platform?.toLowerCase() ?? '';
  const userAgent = navigator.userAgent?.toLowerCase() ?? '';
  return platform.includes('win') || userAgent.includes('windows');
};

const supportsWebAuthn = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  return typeof (window as any).PublicKeyCredential === 'function';
};

export const setTouchIdRequirementOptIn = (enabled: boolean) => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    localStorage.setItem(TOUCH_ID_REQUIREMENT_OPT_IN_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors; failing closed here would re-enable platform prompts by accident.
  }
};

const hasTouchIdRequirementOptIn = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const win = window as any;
  if (win.__AGLIT_REQUIRE_TOUCH_ID__ === true) {
    return true;
  }
  try {
    return localStorage.getItem(TOUCH_ID_REQUIREMENT_OPT_IN_KEY) === 'true';
  } catch {
    return false;
  }
};

export const shouldRequireTouchId = (): boolean => {
  if (!hasTouchIdRequirementOptIn()) {
    return false;
  }
  if (isMobileEmbedClient()) {
    return false;
  }
  if (isMacPlatform()) {
    return true;
  }
  if (isWindowsPlatform()) {
    return true;
  }
  return false;
};

const toBase64Url = (bytes: ArrayBuffer): string => {
  const binary = String.fromCharCode(...new Uint8Array(bytes));
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

const fromBase64Url = (value: string): ArrayBuffer => {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
};

const getStoredCredentialId = (): ArrayBuffer | null => {
  if (cachedCredentialId !== undefined) {
    return cachedCredentialId;
  }
  try {
    const stored = localStorage.getItem(WEBAUTHN_CREDENTIAL_ID_KEY);
    if (!stored) {
      cachedCredentialId = null;
      return null;
    }
    cachedCredentialId = fromBase64Url(stored);
    return cachedCredentialId;
  } catch {
    cachedCredentialId = null;
    return null;
  }
};

const storeCredentialId = (rawId: ArrayBuffer) => {
  try {
    localStorage.setItem(WEBAUTHN_CREDENTIAL_ID_KEY, toBase64Url(rawId));
    cachedCredentialId = rawId;
  } catch {
    // Ignore storage errors; we'll re-register next time.
    cachedCredentialId = null;
  }
};

const getRandomChallenge = (size = 32): Uint8Array<ArrayBuffer> => {
  const buffer = new ArrayBuffer(size);
  const challenge = new Uint8Array(buffer);
  crypto.getRandomValues(challenge);
  return challenge;
};

const getRelyingPartyId = (): string | undefined => {
  if (typeof window === 'undefined') {
    return undefined;
  }
  const hostname = window.location?.hostname;
  if (!hostname || hostname === 'localhost') {
    return undefined;
  }
  return hostname;
};

const isWindowsHelloAvailable = async (): Promise<boolean> => {
  const now = Date.now();
  if (cachedWindowsHelloAvailability && cachedWindowsHelloAvailability.expiresAt > now) {
    return cachedWindowsHelloAvailability.value;
  }

  try {
    const available =
      typeof (window as any).PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable ===
        'function' &&
      (await (window as any).PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
    cachedWindowsHelloAvailability = {
      value: Boolean(available),
      expiresAt: now + WINDOWS_HELLO_AVAILABILITY_TTL_MS,
    };
    return Boolean(available);
  } catch {
    cachedWindowsHelloAvailability = {
      value: false,
      expiresAt: now + WINDOWS_HELLO_AVAILABILITY_TTL_MS,
    };
    return false;
  }
};

type EnsurePlatformCredentialResult = {
  credentialId: ArrayBuffer | null;
  createdNow: boolean;
};

const ensurePlatformCredential = async (): Promise<EnsurePlatformCredentialResult> => {
  if (!supportsWebAuthn()) {
    return { credentialId: null, createdNow: false };
  }

  const existing = getStoredCredentialId();
  if (existing) {
    return { credentialId: existing, createdNow: false };
  }

  const rpId = getRelyingPartyId();
  const rp = rpId ? { name: 'Aglit AI', id: rpId } : { name: 'Aglit AI' };

  try {
    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge: getRandomChallenge(),
        rp,
        user: {
          id: getRandomChallenge(16),
          name: 'Aglit AI',
          displayName: 'Aglit AI',
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
        },
        timeout: 60_000,
        attestation: 'none',
      },
    })) as PublicKeyCredential | null;

    if (!credential) {
      return { credentialId: null, createdNow: false };
    }

    storeCredentialId(credential.rawId);
    return { credentialId: credential.rawId, createdNow: true };
  } catch (error) {
    console.warn('[TouchId] Windows Hello registration failed:', error);
    return { credentialId: null, createdNow: false };
  }
};

const requireWindowsHello = async (): Promise<TouchIdResult> => {
  if (!supportsWebAuthn()) {
    return {
      success: false,
      supported: false,
      error: 'Windows Hello is not supported on this device.',
    };
  }

  const available = await isWindowsHelloAvailable();
  if (!available) {
    return {
      success: false,
      supported: false,
      error: 'Windows Hello is not available.',
    };
  }

  const { credentialId, createdNow } = await ensurePlatformCredential();
  if (!credentialId) {
    return { success: false, supported: true, error: 'Windows Hello setup failed.' };
  }

  // First-run registration already required user verification. Skip an immediate second
  // assertion challenge so the initial prompt flow feels responsive.
  if (createdNow) {
    return { success: true, supported: true };
  }

  try {
    const publicKey: PublicKeyCredentialRequestOptions = {
      challenge: getRandomChallenge(),
      allowCredentials: [
        {
          type: 'public-key',
          id: credentialId,
        },
      ],
      timeout: 60_000,
      userVerification: 'required',
    };
    const rpId = getRelyingPartyId();
    if (rpId) {
      publicKey.rpId = rpId;
    }

    const assertion = (await navigator.credentials.get({
      publicKey,
    })) as PublicKeyCredential | null;

    if (!assertion) {
      return { success: false, supported: true, error: 'Windows Hello failed.' };
    }

    return { success: true, supported: true };
  } catch (error) {
    return {
      success: false,
      supported: true,
      error: error instanceof Error ? error.message : 'Windows Hello failed',
    };
  }
};

export async function requireTouchId(reason: string): Promise<TouchIdResult> {
  if (!isMacPlatform()) {
    if (isWindowsPlatform()) {
      return requireWindowsHello();
    }
    return {
      success: false,
      supported: false,
      error: 'Biometric authentication is not supported on this platform.',
    };
  }

  const api = (window as any)?.electronAPI;
  if (!api?.invoke) {
    return { success: false, supported: false, error: 'Touch ID is not available.' };
  }

  try {
    const result = (await api.invoke(TOUCH_ID_CHANNEL, {
      reason,
    })) as TouchIdResult | undefined;
    if (result?.success) {
      return { success: true, supported: true };
    }
    return {
      success: false,
      supported: result?.supported ?? true,
      error: result?.error,
    };
  } catch (error) {
    return {
      success: false,
      supported: true,
      error: error instanceof Error ? error.message : 'Touch ID failed',
    };
  }
}
