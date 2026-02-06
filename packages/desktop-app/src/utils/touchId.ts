type TouchIdResult = {
  success: boolean;
  supported: boolean;
  error?: string;
};

const TOUCH_ID_CHANNEL = 'app:require-touch-id';
const WEBAUTHN_CREDENTIAL_ID_KEY = 'aglit.webauthn.platformCredentialId';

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

export const shouldRequireTouchId = (): boolean => {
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
  try {
    const stored = localStorage.getItem(WEBAUTHN_CREDENTIAL_ID_KEY);
    if (!stored) {
      return null;
    }
    return fromBase64Url(stored);
  } catch {
    return null;
  }
};

const storeCredentialId = (rawId: ArrayBuffer) => {
  try {
    localStorage.setItem(WEBAUTHN_CREDENTIAL_ID_KEY, toBase64Url(rawId));
  } catch {
    // Ignore storage errors; we'll re-register next time.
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

const ensurePlatformCredential = async (): Promise<ArrayBuffer | null> => {
  if (!supportsWebAuthn()) {
    return null;
  }

  const existing = getStoredCredentialId();
  if (existing) {
    return existing;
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
      return null;
    }

    storeCredentialId(credential.rawId);
    return credential.rawId;
  } catch (error) {
    console.warn('[TouchId] Windows Hello registration failed:', error);
    return null;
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

  try {
    const available =
      typeof (window as any).PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable ===
        'function' &&
      (await (window as any).PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
    if (!available) {
      return {
        success: false,
        supported: false,
        error: 'Windows Hello is not available.',
      };
    }
  } catch {
    return {
      success: false,
      supported: false,
      error: 'Windows Hello is not available.',
    };
  }

  const credentialId = await ensurePlatformCredential();
  if (!credentialId) {
    return { success: false, supported: true, error: 'Windows Hello setup failed.' };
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
