/** Native WebViews keep private keys in the native process. Missing bridges never enable browser fallback. */
export function isNativeRemoteSessionContext(): boolean {
  if (typeof window === 'undefined') return false;
  const target = window as any;
  return (
    typeof target.ReactNativeWebView?.postMessage === 'function' ||
    typeof target.__AGLIT_MOBILE_CRYPTO_REQUEST__ === 'function' ||
    target.__AGLIT_MOBILE_CLIENT__ === true ||
    target.__AGLIT_MOBILE_BRIDGE_READY__ === true
  );
}

export function getNativeRemoteDeviceId(): string | null {
  if (!isNativeRemoteSessionContext()) return null;
  const deviceId = (window as any).__AGLIT_REMOTE_DEVICE_ID__;
  return typeof deviceId === 'string' && deviceId.trim() ? deviceId.trim() : null;
}

function captureNativeScope(): () => void {
  const target = window as any;
  const scope = target.__AGLIT_NATIVE_SESSION_SCOPE__;
  const deviceId = getNativeRemoteDeviceId();
  if (typeof scope !== 'string' || !scope || !deviceId)
    throw new Error('Native identity scope is unavailable');
  return () => {
    if (scope !== target.__AGLIT_NATIVE_SESSION_SCOPE__ || deviceId !== getNativeRemoteDeviceId())
      throw new Error('Native identity scope changed');
  };
}

export async function getNativeRemoteBootstrapKeys(): Promise<{
  encryptionKeyPair: { privateKey: null; publicKeyBase64: string };
  signingKeyInfo: { publicKeyBase64: string; algorithm: 'Ed25519' | 'RSA-SHA256' };
} | null> {
  if (!isNativeRemoteSessionContext()) return null;
  const target = window as any;
  const assertCurrent = captureNativeScope();
  const bridge = target.__AGLIT_MOBILE_CRYPTO_REQUEST__;
  if (typeof bridge !== 'function') throw new Error('Native encryption bridge is unavailable');
  const encryption = await bridge({ operation: 'getKeyInfo' });
  assertCurrent();
  const signing = target.__AGLIT_RESTORED_SIGNING_KEYS__;
  if (
    !encryption?.publicKeyBase64 ||
    encryption.algorithm !== 'ECDH-P256' ||
    !signing?.publicKeyBase64 ||
    !['Ed25519', 'RSA-SHA256'].includes(signing.algorithm)
  ) {
    throw new Error('Native client public keys are unavailable');
  }
  return {
    encryptionKeyPair: { privateKey: null, publicKeyBase64: encryption.publicKeyBase64 },
    signingKeyInfo: { publicKeyBase64: signing.publicKeyBase64, algorithm: signing.algorithm },
  };
}

export async function commitNativeRemoteBootstrap(
  bootstrap: {
    authenticatedEmail: string | null;
    sessionId: string | null;
    sessionToken: string | null;
    serverEncryptionPublicKey: string | null;
    deviceIdentityProof?: unknown;
    verifiedIdentityFingerprint?: string;
    identityVerifiedByUser?: boolean;
  },
  clientEncryptionPublicKey: string,
  expected: { deviceId: string | null; accountId: string | null }
): Promise<void> {
  if (!isNativeRemoteSessionContext()) return;
  const target = window as any;
  const assertCurrent = captureNativeScope();
  if (
    !expected.accountId ||
    bootstrap.authenticatedEmail?.trim().toLowerCase() !== expected.accountId ||
    !expected.deviceId ||
    expected.deviceId !== getNativeRemoteDeviceId()
  ) {
    throw new Error('Native bootstrap account or device mismatch');
  }
  const bridge = target.__AGLIT_MOBILE_CRYPTO_REQUEST__;
  if (typeof bridge !== 'function') throw new Error('Native identity bridge is unavailable');
  const accepted = await bridge({
    operation: 'commitBootstrap',
    payload: {
      type: 'remoteSessionCommitted',
      version: 1,
      scopeId: target.__AGLIT_NATIVE_SESSION_SCOPE__,
      deviceId: expected.deviceId,
      authenticatedEmail: bootstrap.authenticatedEmail,
      sessionId: bootstrap.sessionId,
      sessionToken: bootstrap.sessionToken,
      serverPublicKey: bootstrap.serverEncryptionPublicKey,
      clientEncryptionPublicKey,
      deviceIdentityProof: bootstrap.deviceIdentityProof,
      verifiedIdentityFingerprint: bootstrap.verifiedIdentityFingerprint,
      identityVerifiedByUser: bootstrap.identityVerifiedByUser,
    },
  });
  assertCurrent();
  if (accepted !== true) throw new Error('Native device identity verification failed');
  target.__AGLIT_REMOTE_SESSION_ID__ = bootstrap.sessionId;
}
