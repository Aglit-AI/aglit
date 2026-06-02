import { PUBLIC_API_REMOTE_AUTH_SESSION_HEADER } from '@aglit-ai/public-api-client';
import {
  appendQueryParamIfMissing,
  buildRemoteSessionHeaders,
  deriveECDHPublicKeyBase64,
  deriveRemoteSessionAesKeyFromEcdh,
  encryptRemoteSessionPayload,
  prepareEncryptedRemoteSessionRequest,
  prepareSignedRemoteSessionRequest,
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

      try {
        return prepareSignedRemoteSessionRequest(body ?? {}, {
          signing: signingKeysRef.current,
          remoteSessionToken,
          bearerToken,
          headers,
          generateNonce,
          signRequest: ({ privateKeyBase64, body: requestBody, nonce, algorithm }) =>
            signRequestWithKey(privateKeyBase64, requestBody, nonce, algorithm),
        }).headers;
      } catch (error) {
        console.warn(
          '[buildAuthHeaders] Failed to sign request, clearing corrupt keys and forcing fresh 2FA:',
          error
        );
        resetRemoteAccessCredentials?.('signing_failed');
      }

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
        resetRemoteAccessCredentials?.('signing_failed');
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
        const aesKey = deriveRemoteSessionAesKeyFromEcdh({
          privateKeyBase64: encKeys.privateKeyBase64,
          serverPublicKeyBase64: encKeys.serverPublicKeyBase64,
        });
        derivedAesKeyRef.current = aesKey;
        return encryptRemoteSessionPayload(body, aesKey, ExpoCrypto.getRandomBytes);
      } catch (error) {
        console.warn('[encryptRequestBody] Failed to encrypt body:', error);
        return body;
      }
    },
    [derivedAesKeyRef, encryptionKeysRef]
  );

  const applyServerEncryptionPublicKey = useCallback(
    (serverPublicKeyBase64: string | null | undefined): boolean => {
      const normalizedServerKey =
        typeof serverPublicKeyBase64 === 'string' && serverPublicKeyBase64.trim().length > 0
          ? serverPublicKeyBase64.trim()
          : null;
      if (!normalizedServerKey) {
        return false;
      }

      const currentEncryptionKeys = encryptionKeysRef.current;
      if (!currentEncryptionKeys?.privateKeyBase64) {
        return false;
      }

      const nextEncryptionKeys = {
        ...currentEncryptionKeys,
        publicKeyBase64:
          currentEncryptionKeys.publicKeyBase64 ||
          deriveECDHPublicKeyBase64(currentEncryptionKeys.privateKeyBase64),
        serverPublicKeyBase64: normalizedServerKey,
      };
      encryptionKeysRef.current = nextEncryptionKeys;
      try {
        derivedAesKeyRef.current = deriveRemoteSessionAesKeyFromEcdh({
          privateKeyBase64: currentEncryptionKeys.privateKeyBase64,
          serverPublicKeyBase64: normalizedServerKey,
        });
      } catch (error) {
        derivedAesKeyRef.current = null;
        console.warn('[remote-auth] Failed to derive AES key from server header:', error);
      }

      if (typeof encryptionKeysStorageKey === 'string' && encryptionKeysStorageKey.length > 0) {
        void SecureStore.setItemAsync(
          encryptionKeysStorageKey,
          JSON.stringify(nextEncryptionKeys)
        ).catch(error =>
          console.warn('[remote-auth] Failed to persist server encryption key:', error)
        );
      }
      syncRemoteSessionMapForActiveDevice?.(undefined, undefined, normalizedServerKey);
      return true;
    },
    [
      derivedAesKeyRef,
      encryptionKeysRef,
      encryptionKeysStorageKey,
      syncRemoteSessionMapForActiveDevice,
    ]
  );

  const decryptResponseData = useCallback(
    <T>(data: unknown): T => {
      if (!isEncryptedEnvelope(data)) {
        return data as T;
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

  const decryptResponseDataWithServerKeyCandidate = useCallback(
    <T>(data: unknown, serverPublicKeyBase64: string | null | undefined): T => {
      if (!isEncryptedEnvelope(data)) {
        applyServerEncryptionPublicKey(serverPublicKeyBase64);
        return data as T;
      }

      try {
        return decryptResponseData<T>(data);
      } catch (initialError) {
        const normalizedServerKey =
          typeof serverPublicKeyBase64 === 'string' && serverPublicKeyBase64.trim().length > 0
            ? serverPublicKeyBase64.trim()
            : null;
        const currentEncryptionKeys = encryptionKeysRef.current;
        if (!normalizedServerKey || !currentEncryptionKeys?.privateKeyBase64) {
          throw initialError;
        }

        try {
          const candidateAesKey = deriveRemoteSessionAesKeyFromEcdh({
            privateKeyBase64: currentEncryptionKeys.privateKeyBase64,
            serverPublicKeyBase64: normalizedServerKey,
          });
          const decrypted = decryptPayload(candidateAesKey, data) as T;
          applyServerEncryptionPublicKey(normalizedServerKey);
          return decrypted;
        } catch (candidateError) {
          console.warn('[remote-auth] Server encryption header did not decrypt response', {
            initialError:
              initialError instanceof Error ? initialError.message : String(initialError),
            candidateError:
              candidateError instanceof Error ? candidateError.message : String(candidateError),
          });
          throw initialError;
        }
      }
    },
    [
      applyServerEncryptionPublicKey,
      decryptPayload,
      decryptResponseData,
      encryptionKeysRef,
      isEncryptedEnvelope,
    ]
  );

  const parseRemoteJsonResponse = useCallback(
    async <T>(response: Response): Promise<T> => {
      const serverEncryptionPublicKey = response.headers.get('x-aglit-server-encryption-key');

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
        return {} as T;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error('Invalid JSON response');
      }

      return decryptResponseDataWithServerKeyCandidate<T>(parsed, serverEncryptionPublicKey);
    },
    [decryptResponseDataWithServerKeyCandidate, handleRemoteSessionEncryptionFailure]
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
      void method;
      const finalBody = options?.encrypt ? encryptRequestBody(body) : body;

      return {
        headers: {
          'Content-Type': 'application/json',
          ...buildAuthHeaders(finalBody),
        },
        body: JSON.stringify(finalBody),
      };
    },
    [buildAuthHeaders, encryptRequestBody]
  );

  const prepareRemoteSessionRequest = useCallback(
    (
      body: unknown,
      options?: { encrypt?: boolean; remoteSessionToken?: string | null }
    ): { headers: Record<string, string>; jsonBody: unknown } => {
      const remoteSessionToken =
        options && Object.prototype.hasOwnProperty.call(options, 'remoteSessionToken')
          ? (options.remoteSessionToken ?? null)
          : remoteSessionTokenRef.current;
      if (options?.encrypt) {
        try {
          return prepareEncryptedRemoteSessionRequest(body, {
            signing: signingKeysRef.current,
            encryption: encryptionKeysRef.current,
            remoteSessionToken,
            bearerToken: spoofTokenRef.current || accessTokenRef.current,
            headers: {
              ...buildBearerAuthHeaders(),
              ...buildRemoteAccessMetadataHeaders(),
            },
            randomBytes: ExpoCrypto.getRandomBytes,
            generateNonce,
            signRequest: ({ privateKeyBase64, body: requestBody, nonce, algorithm }) =>
              signRequestWithKey(privateKeyBase64, requestBody, nonce, algorithm),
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
          remoteSessionToken,
          bearerToken: spoofTokenRef.current || accessTokenRef.current,
          headers: {
            ...buildBearerAuthHeaders(),
            ...buildRemoteAccessMetadataHeaders(),
          },
          generateNonce,
          signRequest: ({ privateKeyBase64, body: requestBody, nonce, algorithm }) =>
            signRequestWithKey(privateKeyBase64, requestBody, nonce, algorithm),
        });
      } catch (error) {
        console.warn(
          '[prepareRemoteSessionRequest] Failed to sign request, clearing corrupt keys and forcing fresh 2FA:',
          error
        );
        resetRemoteAccessCredentials?.('signing_failed');
        return {
          headers: buildRemoteSessionHeaders({
            headers: {
              ...buildBearerAuthHeaders(),
              ...buildRemoteAccessMetadataHeaders(),
            },
            bearerToken: spoofTokenRef.current || accessTokenRef.current,
            remoteSessionToken,
            payload: body,
          }),
          jsonBody: body ?? {},
        };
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
