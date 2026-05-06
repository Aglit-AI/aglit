import {
  appendQueryParamIfMissing,
  buildRemoteSessionHeaders,
  withRemoteSessionDecryption,
  withRemoteSessionDecryptionSync,
  withRemoteSessionEncryptionSync,
} from '@aglit-ai/public-api-client';
import { useCallback } from 'react';

export function useMobileRemoteAuthTransport(props: any) {
  const {
    accessTokenRef,
    spoofTokenRef,
    userEmail,
    oauthProviderRef,
    publicSessionIdRef,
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

  const buildBearerAuthHeaders = useCallback((): Record<string, string> => {
    const sessionId = publicSessionIdRef.current;
    const csrfToken = csrfTokenRef.current;
    const cookieHeaders: Record<string, string> = {};
    if (sessionId && sessionId.length > 0) {
      const cookieParts = [`aglit_session_id=${encodeURIComponent(sessionId)}`];
      if (csrfToken && csrfToken.length > 0) {
        cookieParts.push(`aglit_csrf_token=${encodeURIComponent(csrfToken)}`);
      }
      cookieHeaders.Cookie = cookieParts.join('; ');
    }

    const spoofToken = spoofTokenRef.current;
    if (spoofToken && spoofToken.length > 0) {
      const bearerToken = spoofToken.startsWith('Bearer ') ? spoofToken : `Bearer ${spoofToken}`;
      return {
        ...cookieHeaders,
        Authorization: bearerToken,
        'X-Aglit-Authorization': bearerToken,
      };
    }

    const token = accessTokenRef.current;
    if (token && token.length > 0) {
      const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      return {
        ...cookieHeaders,
        Authorization: bearerToken,
        'X-Aglit-Authorization': bearerToken,
      };
    }

    return cookieHeaders;
  }, [accessTokenRef, csrfTokenRef, oauthProviderRef, publicSessionIdRef, spoofTokenRef]);

  const buildAuthHeaders = useCallback(
    (body?: unknown): Record<string, string> => {
      const csrfToken = csrfTokenRef.current;
      const remoteSessionToken = remoteSessionTokenRef.current;
      const signingKeys = signingKeysRef.current;
      const normalizedUserEmail =
        typeof userEmail === 'string' && userEmail.trim().length > 0
          ? userEmail.trim().toLowerCase()
          : null;

      const headers: Record<string, string> = {};

      if (normalizedUserEmail) {
        headers['X-Aglit-User-Email'] = normalizedUserEmail;
      }

      if (csrfToken && csrfToken.length > 0) {
        headers['X-AGLIT-CSRF'] = csrfToken;
      }

      let signingHeaders: Record<string, string> | null = null;
      if (signingKeys?.privateKeyBase64) {
        try {
          const nonce = generateNonce();
          const signature = signRequestWithKey(
            signingKeys.privateKeyBase64,
            body ?? {},
            nonce,
            signingKeys.algorithm ?? 'Ed25519'
          );
          signingHeaders = {
            'x-aglit-request-nonce': nonce,
            'x-aglit-request-signature': signature,
          };
        } catch (error) {
          console.warn(
            '[buildAuthHeaders] Failed to sign request, clearing corrupt keys and forcing fresh 2FA:',
            error
          );
          resetRemoteAccessCredentials('signing_failed');
        }
      }

      const spoofToken = spoofTokenRef.current;
      const token = accessTokenRef.current;
      const bearerToken = spoofToken && spoofToken.length > 0 ? spoofToken : token;

      return buildRemoteSessionHeaders({
        headers: {
          ...buildBearerAuthHeaders(),
          ...headers,
        },
        bearerToken,
        remoteSessionToken,
        signingHeaders,
        payload: body,
      });
    },
    [
      accessTokenRef,
      buildBearerAuthHeaders,
      csrfTokenRef,
      generateNonce,
      remoteSessionTokenRef,
      resetRemoteAccessCredentials,
      signRequestWithKey,
      signingKeysRef,
      spoofTokenRef,
      userEmail,
    ]
  );

  const appendRemoteAccessDeviceId = useCallback(
    (url: string, overrideDeviceId?: string | null): string => {
      const deviceId = overrideDeviceId ?? activeRemoteDeviceIdRef.current;
      if (!deviceId) {
        return url;
      }
      return appendQueryParamIfMissing(url, 'deviceId', deviceId);
    },
    [activeRemoteDeviceIdRef]
  );

  const getSigningHeaders = useCallback(
    (body: unknown): Record<string, string> => {
      const signingKeys = signingKeysRef.current;
      if (!signingKeys?.privateKeyBase64) {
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
        return body;
      }

      try {
        let aesKey = derivedAesKeyRef.current;
        if (!aesKey) {
          aesKey = deriveAESKey(encKeys.privateKeyBase64, encKeys.serverPublicKeyBase64);
          derivedAesKeyRef.current = aesKey;
        }
        return withRemoteSessionEncryptionSync({
          payload: body,
          encrypt: (payload: unknown) => encryptPayload(aesKey, payload),
          source: 'mobile-remote-auth-transport',
        });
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
        return withRemoteSessionDecryptionSync({
          payload: data,
          decrypt: (payload: unknown) =>
            decryptPayload(derivedAesKeyRef.current as Uint8Array, payload),
          source: 'mobile-remote-auth-transport',
          message: 'Encryption key missing for this device. Approve the device again.',
        }) as T;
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
    const remoteSessionToken = remoteSessionTokenRef.current;
    const signingKeys = signingKeysRef.current;
    let signingHeaders: Record<string, string> | null = null;
    if (signingKeys?.privateKeyBase64) {
      try {
        const nonce = generateNonce();
        const signature = signRequestWithKey(
          signingKeys.privateKeyBase64,
          {},
          nonce,
          signingKeys.algorithm ?? 'Ed25519'
        );
        signingHeaders = {
          'x-aglit-request-nonce': nonce,
          'x-aglit-request-signature': signature,
        };
      } catch (error) {
        console.warn('[preview] Failed to sign preview image request:', error);
      }
    }

    return buildRemoteSessionHeaders({
      headers: {
        ...buildBearerAuthHeaders(),
      },
      remoteSessionToken,
      signingHeaders,
    });
  }, [
    buildBearerAuthHeaders,
    generateNonce,
    remoteSessionTokenRef,
    signRequestWithKey,
    signingKeysRef,
  ]);

  const buildProtectedAssetImageHeaders = useCallback(
    (): Record<string, string> =>
      buildRemoteSessionHeaders({
        headers: {
          ...buildBearerAuthHeaders(),
        },
        remoteSessionToken: remoteSessionTokenRef.current,
      }),
    [buildBearerAuthHeaders, remoteSessionTokenRef]
  );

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
          ...buildRemoteSessionHeaders({
            headers: buildAuthHeaders(finalBody),
            signingHeaders,
            payload: finalBody,
          }),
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
