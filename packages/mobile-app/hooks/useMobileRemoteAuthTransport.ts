import { useCallback } from 'react';

export function useMobileRemoteAuthTransport(props: any) {
  const {
    accessTokenRef,
    oauthProviderRef,
    csrfTokenRef,
    remoteSessionTokenRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    activeRemoteDeviceIdRef,
    resetRemoteAccessCredentials,
    generateNonce,
    signRequestWithKey,
    encryptPayload,
    deriveAESKey,
    decryptPayload,
    isEncryptedEnvelope,
  } = props;

  const buildAuthHeaders = useCallback(
    (body?: unknown): Record<string, string> => {
      const token = accessTokenRef.current;
      const oauthProvider = oauthProviderRef.current;
      const csrfToken = csrfTokenRef.current;
      const remoteSessionToken = remoteSessionTokenRef.current;
      const signingKeys = signingKeysRef.current;
      const shouldUseBearerAuth = oauthProvider === 'google';

      console.log(
        '[buildAuthHeaders] Token:',
        token ? 'present' : 'missing',
        'provider:',
        oauthProvider
      );
      console.log('[buildAuthHeaders] CSRF token:', csrfToken ? csrfToken : 'missing');
      console.log(
        '[buildAuthHeaders] Remote session token:',
        remoteSessionToken ? 'present' : 'missing'
      );
      console.log('[buildAuthHeaders] Signing keys:', signingKeys ? 'present' : 'missing');

      const headers: Record<string, string> = {};
      if (shouldUseBearerAuth && token && token.length > 0) {
        const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
        headers.Authorization = bearerToken;
        headers['X-Aglit-Authorization'] = bearerToken;
      }

      if (csrfToken && csrfToken.length > 0) {
        headers['X-AGLIT-CSRF'] = csrfToken;
        console.log('[buildAuthHeaders] Added X-AGLIT-CSRF header');
      } else {
        console.warn('[buildAuthHeaders] No CSRF token available - request will fail!');
      }

      if (remoteSessionToken && remoteSessionToken.length > 0) {
        headers['X-Aglit-Remote-Session'] = remoteSessionToken;
        console.log('[buildAuthHeaders] Added X-Aglit-Remote-Session header');
      }

      if (signingKeys?.privateKeyBase64) {
        try {
          const nonce = generateNonce();
          const signature = signRequestWithKey(
            signingKeys.privateKeyBase64,
            body ?? {},
            nonce,
            signingKeys.algorithm ?? 'Ed25519'
          );
          headers['x-aglit-request-nonce'] = nonce;
          headers['x-aglit-request-signature'] = signature;
          console.log('[buildAuthHeaders] Added signing headers');
        } catch (error) {
          console.warn(
            '[buildAuthHeaders] Failed to sign request, clearing corrupt keys and forcing fresh 2FA:',
            error
          );
          resetRemoteAccessCredentials('signing_failed');
        }
      }

      return headers;
    },
    [
      accessTokenRef,
      csrfTokenRef,
      generateNonce,
      oauthProviderRef,
      remoteSessionTokenRef,
      resetRemoteAccessCredentials,
      signRequestWithKey,
      signingKeysRef,
    ]
  );

  const appendRemoteAccessDeviceId = useCallback(
    (url: string, overrideDeviceId?: string | null): string => {
      const deviceId = overrideDeviceId ?? activeRemoteDeviceIdRef.current;
      if (!deviceId) {
        return url;
      }
      const separator = url.includes('?') ? '&' : '?';
      return `${url}${separator}deviceId=${encodeURIComponent(deviceId)}`;
    },
    [activeRemoteDeviceIdRef]
  );

  const getSigningHeaders = useCallback(
    (body: unknown): Record<string, string> => {
      const signingKeys = signingKeysRef.current;
      if (!signingKeys?.privateKeyBase64) {
        console.log('[getSigningHeaders] No signing keys available');
        return {};
      }

      try {
        const nonce = generateNonce();
        const signature = signRequestWithKey(
          signingKeys.privateKeyBase64,
          body,
          nonce,
          signingKeys.algorithm ?? 'Ed25519'
        );
        console.log('[getSigningHeaders] Generated signature for request');
        return {
          'x-aglit-request-nonce': nonce,
          'x-aglit-request-signature': signature,
        };
      } catch (error) {
        console.warn(
          '[getSigningHeaders] Failed to sign request, clearing corrupt keys and forcing fresh 2FA:',
          error
        );
        resetRemoteAccessCredentials('signing_failed');
        return {};
      }
    },
    [generateNonce, resetRemoteAccessCredentials, signRequestWithKey, signingKeysRef]
  );

  const encryptRequestBody = useCallback(
    (body: unknown): unknown => {
      const encKeys = encryptionKeysRef.current;
      if (!encKeys?.privateKeyBase64 || !encKeys?.serverPublicKeyBase64) {
        console.log('[encryptRequestBody] No encryption keys available');
        return body;
      }

      try {
        let aesKey = derivedAesKeyRef.current;
        if (!aesKey) {
          aesKey = deriveAESKey(encKeys.privateKeyBase64, encKeys.serverPublicKeyBase64);
          derivedAesKeyRef.current = aesKey;
        }

        const encrypted = encryptPayload(aesKey, body);
        console.log('[encryptRequestBody] Encrypted request body');
        return encrypted;
      } catch (error) {
        console.warn('[encryptRequestBody] Failed to encrypt body:', error);
        return body;
      }
    },
    [decryptPayload, deriveAESKey, derivedAesKeyRef, encryptPayload, encryptionKeysRef]
  );

  const decryptResponseData = useCallback(
    <T>(data: unknown): T => {
      if (!isEncryptedEnvelope(data)) {
        return data as T;
      }

      if (!derivedAesKeyRef.current) {
        console.warn('[decryptResponseData] Encrypted response but no AES key available');
        const error = new Error('no decryption key');
        throw error;
      }

      try {
        return decryptPayload(derivedAesKeyRef.current, data) as T;
      } catch (err) {
        console.error('[decryptResponseData] Decryption failed - keys may be out of sync:', err);
        const error = new Error(
          `Decryption failed: ${err instanceof Error ? err.message : 'invalid ghash tag'}`
        );
        throw error;
      }
    },
    [decryptPayload, derivedAesKeyRef, isEncryptedEnvelope]
  );

  const ensurePreviewAesKey = useCallback((): Uint8Array | null => {
    if (derivedAesKeyRef.current) {
      return derivedAesKeyRef.current;
    }
    const encryptionKeys = encryptionKeysRef.current;
    if (!encryptionKeys?.privateKeyBase64 || !encryptionKeys?.serverPublicKeyBase64) {
      return null;
    }
    try {
      const aesKey = deriveAESKey(
        encryptionKeys.privateKeyBase64,
        encryptionKeys.serverPublicKeyBase64
      );
      derivedAesKeyRef.current = aesKey;
      return aesKey;
    } catch (error) {
      console.warn('[preview] Failed to derive AES key for preview image:', error);
      return null;
    }
  }, [deriveAESKey, derivedAesKeyRef, encryptionKeysRef]);

  const buildPreviewAssetHeaders = useCallback((): Record<string, string> => {
    const token = accessTokenRef.current;
    const oauthProvider = oauthProviderRef.current;
    const headers: Record<string, string> = {};

    if (oauthProvider === 'google' && token) {
      const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      headers.Authorization = bearerToken;
      headers['X-Aglit-Authorization'] = bearerToken;
    }

    const remoteSessionToken = remoteSessionTokenRef.current;
    if (remoteSessionToken && remoteSessionToken.length > 0) {
      headers['X-Aglit-Remote-Session'] = remoteSessionToken;
    }

    const signingKeys = signingKeysRef.current;
    if (signingKeys?.privateKeyBase64) {
      try {
        const nonce = generateNonce();
        const signature = signRequestWithKey(
          signingKeys.privateKeyBase64,
          {},
          nonce,
          signingKeys.algorithm ?? 'Ed25519'
        );
        headers['x-aglit-request-nonce'] = nonce;
        headers['x-aglit-request-signature'] = signature;
      } catch (error) {
        console.warn('[preview] Failed to sign preview image request:', error);
      }
    }

    return headers;
  }, [
    accessTokenRef,
    generateNonce,
    oauthProviderRef,
    remoteSessionTokenRef,
    signRequestWithKey,
    signingKeysRef,
  ]);

  const buildProtectedAssetImageHeaders = useCallback((): Record<string, string> => {
    const token = accessTokenRef.current;
    const oauthProvider = oauthProviderRef.current;
    const headers: Record<string, string> = {};

    if (oauthProvider === 'google' && token) {
      const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      headers.Authorization = bearerToken;
      headers['X-Aglit-Authorization'] = bearerToken;
    }

    const remoteSessionToken = remoteSessionTokenRef.current;
    if (remoteSessionToken && remoteSessionToken.length > 0) {
      headers['X-Aglit-Remote-Session'] = remoteSessionToken;
    }

    return headers;
  }, [accessTokenRef, oauthProviderRef, remoteSessionTokenRef]);

  const buildSignedRequest = useCallback(
    (
      method: 'POST' | 'PUT' | 'DELETE' | 'PATCH',
      body: unknown,
      options?: { encrypt?: boolean }
    ): { headers: Record<string, string>; body: string } => {
      const finalBody = options?.encrypt ? encryptRequestBody(body) : body;
      const signingHeaders = getSigningHeaders(finalBody);

      return {
        headers: {
          'Content-Type': 'application/json',
          ...buildAuthHeaders(),
          ...signingHeaders,
        },
        body: JSON.stringify(finalBody),
      };
    },
    [buildAuthHeaders, encryptRequestBody, getSigningHeaders]
  );

  return {
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    buildPreviewAssetHeaders,
    buildProtectedAssetImageHeaders,
    buildSignedRequest,
    decryptResponseData,
    encryptRequestBody,
    ensurePreviewAesKey,
    getSigningHeaders,
  };
}
