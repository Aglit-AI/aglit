import { PUBLIC_API_REMOTE_AUTH_SESSION_HEADER } from '@aglit-ai/public-api-client';
import {
  appendQueryParamIfMissing,
  buildRemoteSessionHeaders,
  deriveECDHPublicKeyBase64,
  deriveRemoteSessionAesKeyFromEcdh,
  encryptRemoteSessionPayload,
  prepareEncryptedRemoteSessionRequest,
  prepareSignedRemoteSessionRequest,
  signRaw,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import * as ExpoCrypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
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
    encryptionKeysStorageKey,
    derivedAesKeyRef,
    activeRemoteDeviceIdRef,
    syncRemoteSessionMapForActiveDevice,
    resetRemoteAccessCredentials,
    generateNonce,
    signRequestWithKey,
    decryptPayload,
    isEncryptedEnvelope,
  } = props;

  const handleRemoteSessionEncryptionFailure = useCallback(
    (error: unknown, fallbackReason: string): Error => {
      const message = error instanceof Error ? error.message : String(error ?? '');
      const normalizedMessage = message.trim();
      const lowerMessage = normalizedMessage.toLowerCase();
      const reason =
        lowerMessage.includes('ecdh') ||
        lowerMessage.includes('encryption key') ||
        lowerMessage.includes('no decryption key')
          ? 'no_encryption_key'
          : lowerMessage.includes('decryption failed') || lowerMessage.includes('ghash')
            ? 'e2e_decrypt_failed'
            : fallbackReason;
      if (reason === 'no_encryption_key') {
        console.log(
          '[mobile-remote-auth] Preserving device credentials for no_encryption_key to allow key restore or explicit 2FA recovery'
        );
      }
      const nextError = new Error(
        normalizedMessage.length > 0 ? normalizedMessage : 'Remote session ECDH material is missing'
      ) as Error & { code?: string };
      nextError.code = reason;
      return nextError;
    },
    [derivedAesKeyRef, encryptionKeysRef, resetRemoteAccessCredentials, signingKeysRef]
  );

  const buildBearerAuthHeaders = useCallback((): Record<string, string> => {
    const sessionId = publicSessionIdRef.current;
    const csrfToken = csrfTokenRef.current;
    const sessionHeaders: Record<string, string> = {};
    if (sessionId && sessionId.length > 0) {
      sessionHeaders[PUBLIC_API_REMOTE_AUTH_SESSION_HEADER] = sessionId;
      const cookieParts = [`aglit_session_id=${encodeURIComponent(sessionId)}`];
      if (csrfToken && csrfToken.length > 0) {
        cookieParts.push(`aglit_csrf_token=${encodeURIComponent(csrfToken)}`);
      }
      sessionHeaders.Cookie = cookieParts.join('; ');
    }
    if (csrfToken && csrfToken.length > 0) {
      sessionHeaders['X-AGLIT-CSRF'] = csrfToken;
    }

    const spoofToken = spoofTokenRef.current;
    if (spoofToken && spoofToken.length > 0) {
      const bearerToken = spoofToken.startsWith('Bearer ') ? spoofToken : `Bearer ${spoofToken}`;
      return {
        ...sessionHeaders,
        Authorization: bearerToken,
        'X-Aglit-Authorization': bearerToken,
      };
    }

    const token = accessTokenRef.current;
    if (token && token.length > 0) {
      const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      return {
        ...sessionHeaders,
        Authorization: bearerToken,
        'X-Aglit-Authorization': bearerToken,
      };
    }

    return sessionHeaders;
  }, [accessTokenRef, csrfTokenRef, oauthProviderRef, publicSessionIdRef, spoofTokenRef]);

  const buildRemoteAccessMetadataHeaders = useCallback((): Record<string, string> => {
    const csrfToken = csrfTokenRef.current;
    const normalizedUserEmail =
      typeof userEmail === 'string' && userEmail.trim().length > 0
        ? userEmail.trim().toLowerCase()
        : null;

    const headers: Record<string, string> = {};
    if (normalizedUserEmail) {
      headers['X-Aglit-User-Email'] = normalizedUserEmail;
      headers['x-cloudflare-oauth-email'] = normalizedUserEmail;
    }
    if (csrfToken && csrfToken.length > 0) {
      headers['X-AGLIT-CSRF'] = csrfToken;
    }
    return headers;
  }, [csrfTokenRef, userEmail]);

  const buildAuthHeaders = useCallback(
    (body?: unknown): Record<string, string> => {
      const remoteSessionToken = remoteSessionTokenRef.current;
      const spoofToken = spoofTokenRef.current;
      const token = accessTokenRef.current;
      const bearerToken = spoofToken && spoofToken.length > 0 ? spoofToken : token;
      const headers = {
        ...buildBearerAuthHeaders(),
        ...buildRemoteAccessMetadataHeaders(),
      };

      return buildRemoteSessionHeaders({
        headers,
        bearerToken,
        remoteSessionToken,
        payload: body,
      });
    },
    [
      accessTokenRef,
      buildBearerAuthHeaders,
      buildRemoteAccessMetadataHeaders,
      generateNonce,
      remoteSessionTokenRef,
      resetRemoteAccessCredentials,
      signRequestWithKey,
      signingKeysRef,
      spoofTokenRef,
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

  const getSigningHeaders = useCallback((): never => {
    throw new Error('Use prepareRemoteSessionRequest with explicit method/path context');
  }, []);

  const encryptRequestBody = useCallback(
    (body: unknown): unknown => {
      const encKeys = encryptionKeysRef.current;
      if (!encKeys?.privateKeyBase64 || !encKeys?.serverPublicKeyBase64) {
        throw handleRemoteSessionEncryptionFailure(new Error('Remote session ECDH material is missing'), 'no_encryption_key');
      }

      try {
        const aesKey = deriveRemoteSessionAesKeyFromEcdh({
          privateKeyBase64: encKeys.privateKeyBase64,
          serverPublicKeyBase64: encKeys.serverPublicKeyBase64,
        });
        derivedAesKeyRef.current = aesKey;
        return encryptRemoteSessionPayload(body, aesKey, ExpoCrypto.getRandomBytes);
      } catch (error) {
        throw handleRemoteSessionEncryptionFailure(error, 'encryption_required');
      }
    },
    [derivedAesKeyRef, encryptionKeysRef, handleRemoteSessionEncryptionFailure]
  );

  const decryptResponseData = useCallback(
    <T>(data: unknown): T => {
      if (!isEncryptedEnvelope(data)) {
        throw handleRemoteSessionEncryptionFailure(new Error('Encrypted remote response required'), 'encryption_required');
      }

      let aesKey = derivedAesKeyRef.current;
      if (!aesKey) {
        const encryptionKeys = encryptionKeysRef.current;
        if (encryptionKeys?.privateKeyBase64 && encryptionKeys?.serverPublicKeyBase64) {
          try {
            aesKey = deriveRemoteSessionAesKeyFromEcdh({
              privateKeyBase64: encryptionKeys.privateKeyBase64,
              serverPublicKeyBase64: encryptionKeys.serverPublicKeyBase64,
            });
            derivedAesKeyRef.current = aesKey;
          } catch (error) {
            console.warn('[decryptResponseData] Failed to derive AES key on demand', error);
          }
        }
      }

      if (!aesKey) {
        console.log('[decryptResponseData] Encrypted response but no AES key available');
        throw handleRemoteSessionEncryptionFailure(
          new Error('Remote session ECDH material is missing'),
          'no_encryption_key'
        );
      }

      try {
        return decryptPayload(aesKey as Uint8Array, data) as T;
      } catch (err) {
        const encryptionKeys = encryptionKeysRef.current;
        if (encryptionKeys?.privateKeyBase64 && encryptionKeys?.serverPublicKeyBase64) {
          try {
            const freshAesKey = deriveRemoteSessionAesKeyFromEcdh({
              privateKeyBase64: encryptionKeys.privateKeyBase64,
              serverPublicKeyBase64: encryptionKeys.serverPublicKeyBase64,
            });
            derivedAesKeyRef.current = freshAesKey;
            return decryptPayload(freshAesKey, data) as T;
          } catch {
            // Fall through to the normal remote-session repair path below.
          }
        }
        console.log('[decryptResponseData] Decryption failed; requesting key repair:', err);
        throw handleRemoteSessionEncryptionFailure(
          new Error(
            `Decryption failed: ${err instanceof Error ? err.message : 'invalid ghash tag'}`
          ),
          'e2e_decrypt_failed'
        );
      }
    },
    [decryptPayload, derivedAesKeyRef, handleRemoteSessionEncryptionFailure, isEncryptedEnvelope]
  );

  const parseRemoteJsonResponse = useCallback(
    async <T>(response: Response): Promise<T> => {
      const contentType = response.headers.get('content-type') || '';
      if (contentType.toLowerCase().includes('text/html')) {
        throw handleRemoteSessionEncryptionFailure(
          new Error('Remote session authentication required'),
          'remote_session_required'
        );
      }

      const rawText = await response.text();
      const trimmed = rawText.trim();
      if (
        trimmed.startsWith('<!DOCTYPE') ||
        trimmed.startsWith('<html') ||
        trimmed.startsWith('<')
      ) {
        throw handleRemoteSessionEncryptionFailure(
          new Error('Remote session authentication required'),
          'remote_session_required'
        );
      }

      if (!trimmed) {
        throw handleRemoteSessionEncryptionFailure(new Error('Encrypted remote response required'), 'encryption_required');
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error('Invalid JSON response');
      }

      if (!response.ok && !isEncryptedEnvelope(parsed)) {
        // Plain failures can request repair, but never supply metadata or replacement keys.
        const record = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
        return { success: false, reason: typeof record.reason === 'string' ? record.reason : 'remote_session_required' } as T;
      }
      return decryptResponseData<T>(parsed);
    },
    [decryptResponseData, handleRemoteSessionEncryptionFailure, isEncryptedEnvelope]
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
      const aesKey = deriveRemoteSessionAesKeyFromEcdh({
        privateKeyBase64: encryptionKeys.privateKeyBase64,
        serverPublicKeyBase64: encryptionKeys.serverPublicKeyBase64,
      });
      derivedAesKeyRef.current = aesKey;
      return aesKey;
    } catch (error) {
      console.warn('[preview] Failed to derive AES key for preview image:', error);
      return null;
    }
  }, [derivedAesKeyRef, encryptionKeysRef]);

  const buildPreviewAssetHeaders = useCallback((path: string): Record<string, string> =>
    prepareSignedRemoteSessionRequest({}, {
      signing: signingKeysRef.current, remoteSessionToken: remoteSessionTokenRef.current,
      headers: buildBearerAuthHeaders(), requestContext: { method: 'GET', path }, generateNonce,
      signRequest: ({ privateKeyBase64, dataToSign, algorithm }) => signRaw(privateKeyBase64, dataToSign, algorithm),
    }).headers,
  [buildBearerAuthHeaders, generateNonce, remoteSessionTokenRef, signingKeysRef]);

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

  const buildSignedRequest = useCallback((): never => {
    throw new Error('Use prepareRemoteSessionRequest with explicit method/path context');
  }, []);

  const prepareRemoteSessionRequest = useCallback(
    (
      body: unknown,
      options?: { encrypt?: boolean; remoteSessionToken?: string | null; requestContext?: { method: string; path: string } }
    ): { headers: Record<string, string>; jsonBody: unknown } => {
      const remoteSessionToken =
        options && Object.prototype.hasOwnProperty.call(options, 'remoteSessionToken')
          ? (options.remoteSessionToken ?? null)
          : remoteSessionTokenRef.current;
      if (options?.encrypt) {
        try {
          return prepareEncryptedRemoteSessionRequest(body, {
            signing: signingKeysRef.current,
            requestContext: options?.requestContext,
            encryption: encryptionKeysRef.current,
            remoteSessionToken,
            bearerToken: spoofTokenRef.current || accessTokenRef.current,
            headers: {
              ...buildBearerAuthHeaders(),
              ...buildRemoteAccessMetadataHeaders(),
            },
            randomBytes: ExpoCrypto.getRandomBytes,
            generateNonce,
            signRequest: ({ privateKeyBase64, dataToSign, algorithm }) =>
              signRaw(privateKeyBase64, dataToSign, algorithm),
            getCachedAesKey: () => null,
            setCachedAesKey: key => {
              derivedAesKeyRef.current = key;
            },
          });
        } catch (error) {
          throw handleRemoteSessionEncryptionFailure(error, 'encryption_required');
        }
      }
      try {
        return prepareSignedRemoteSessionRequest(body ?? {}, {
          signing: signingKeysRef.current,
          requestContext: options?.requestContext,
          remoteSessionToken,
          bearerToken: spoofTokenRef.current || accessTokenRef.current,
          headers: {
            ...buildBearerAuthHeaders(),
            ...buildRemoteAccessMetadataHeaders(),
          },
          generateNonce,
          signRequest: ({ privateKeyBase64, dataToSign, algorithm }) =>
            signRaw(privateKeyBase64, dataToSign, algorithm),
        });
      } catch (error) {
        throw handleRemoteSessionEncryptionFailure(error, 'request_proof_required');
      }
    },
    [
      accessTokenRef,
      buildBearerAuthHeaders,
      buildRemoteAccessMetadataHeaders,
      derivedAesKeyRef,
      encryptionKeysRef,
      generateNonce,
      handleRemoteSessionEncryptionFailure,
      remoteSessionTokenRef,
      resetRemoteAccessCredentials,
      signingKeysRef,
      signRequestWithKey,
      spoofTokenRef,
    ]
  );

  return {
    appendRemoteAccessDeviceId,
    buildAuthHeaders,
    buildPreviewAssetHeaders,
    buildProtectedAssetImageHeaders,
    buildSignedRequest,
    decryptResponseData,
    parseRemoteJsonResponse,
    encryptRequestBody,
    ensurePreviewAesKey,
    getSigningHeaders,
    prepareRemoteSessionRequest,
  };
}
