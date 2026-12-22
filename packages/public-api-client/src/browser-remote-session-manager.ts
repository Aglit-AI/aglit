import { isNativeRemoteSessionContext } from './browser-native-bootstrap';
import type { ExpectedDeviceIdentity, DeviceIdentityProof } from '@aglit-ai/crypto/device-identity';
import { prepareRemoteClientEnrollment, getRemoteClientEnrollmentKeys, getOrCreateRemoteEnrollmentKeys, transferPairedBootstrapAssociation } from './browser-device-identity';
import type { RemoteClientEnrollmentRequest } from '@aglit-ai/crypto/remote-client-enrollment';
import { openRemoteBootstrapEnvelope, isRemoteBootstrapEnvelope, type RemoteBootstrapBinding } from '@aglit-ai/crypto/remote-bootstrap-envelope';
import { decodeRemoteHttpResponse } from '@aglit-ai/crypto/remote-http-channel';
import { decryptRemoteSessionPayload, remoteSessionBase64ToBytes, remoteSessionBytesToBase64, type RemoteSessionEncryptedPayloadEnvelope } from '@aglit-ai/crypto/remote-session-crypto';
import {
  captureRemoteSessionCrypto,
  clearDerivedKeyCache,
  clearEncryptionKey,
  decryptBinary,
  decryptPayload,
  configureRemoteSessionEncryptionRuntimeContext,
  decryptPayloadWithAesKeyBase64,
  encryptBinary,
  encryptPayload,
  encryptPayloadWithSealedContent,
  generateEncryptionKeyPair,
  getDerivedAesKeyBase64,
  getEncryptionKeyInfo,
  getStoredEncryptionKeyPair,
  getStoredServerPublicKey,
  hasEncryptionKey,
  isE2EEncryptionReady,
  isEncryptedEnvelope,
  runRemoteSessionCredentialUpdate,
  setServerEncryptionPublicKey,
  storeEncryptionKeyPair,
  tryGetDerivedAesKeyBase64,
  waitForRemoteSessionCredentialUpdate,
  type EncryptedPayloadEnvelope,
} from './browser-remote-session-client';
import {
  configureRequestSigningRuntimeContext,
  deleteSigningKey,
  generateKeyPair,
  getSigningHeaders,
  hasSigningKey,
  importAndStoreKeyPair,
  signUrl,
  storeKeyPair,
  getSigningKeyInfo,
  urlNeedsSigning,
} from '@aglit-ai/crypto/request-signing';

export type PublicApiSecurityBootstrapPayload = {
  authenticated?: unknown;
  message?: unknown;
  error?: unknown;
  reason?: unknown;
  sessionToken?: unknown;
  authSessionId?: unknown;
  sessionId?: unknown;
  remoteSessionId?: unknown;
  sessionOwnerSessionId?: unknown;
  sessionOwnerToken?: unknown;
  authenticatedEmail?: unknown;
  serverEncryptionPublicKey?: unknown;
  deviceIdentityProof?: unknown;
  devicePairingProof?: unknown;
  sealedRequestContent?: unknown;
  clientEnrollment?: unknown;
  workspaceId?: unknown;
  deviceId?: unknown;
  resolvedEmployeeId?: unknown;
  resolvedAgentName?: unknown;
  resolvedAgentShortDescription?: unknown;
  resolvedAgentExamplePhrases?: unknown;
};

export type PublicApiSecurityBootstrapResult = {
  clientEnrollment?: unknown;
  deviceIdentityProof?: DeviceIdentityProof;
  verifiedIdentityFingerprint?: string;
  identityVerifiedByUser?: boolean;
  sessionToken: string | null;
  authSessionId: string | null;
  sessionId: string | null;
  sessionOwnerToken: string | null;
  authenticatedEmail: string | null;
  serverEncryptionPublicKey: string | null;
};

export type PublicApiSecuritySigningKeyPair = {
  privateKey: CryptoKey;
  publicKeyBase64: string;
  privateKeyBase64?: string;
  algorithm?: string | null;
};

export type PublicApiSecurityEncryptionKeyPair = {
  privateKey: CryptoKey | null;
  publicKeyBase64: string;
};

export type PublicApiSecurityBindings = {
  verifyDeviceIdentity?: (payload: PublicApiSecurityBootstrapPayload, expected: ExpectedDeviceIdentity,
    registeredFingerprint?: string | null, replacementFingerprint?: string) => Promise<{
    verifiedIdentityFingerprint: string; identityVerifiedByUser: boolean; commitReplacement?: () => void;
  }>;
  onAuthenticatedBootstrapCommitted?: (
    bootstrap: PublicApiSecurityBootstrapResult,
    clientEncryptionPublicKey: string
  ) => void | Promise<void>;
  /** Runs synchronously after verified credentials have both been published. */
  onAuthenticatedBootstrapPublished?: (
    bootstrap: PublicApiSecurityBootstrapResult,
    clientInstanceId: string | null
  ) => void;
  setRemoteSessionToken: (value: string) => void;
  setRemoteSessionId: (value: string) => void;
  setRemoteUserEmail: (value: string) => void;
  setPublicChatAuthSessionId: (value: string) => void;
  setPublicChatSessionOwnerToken: (sessionId: string, token: string) => void;
  clearRemoteSessionToken: () => void;
  clearRemoteSessionId: () => void;
  clearPublicChatAuthSessionId: () => void;
  storeSigningKeyPair?: (
    userEmail: string,
    privateKey: CryptoKey,
    publicKeyBase64: string,
    algorithm?: string | null
  ) => Promise<void>;
  generateSigningKeyPair?: (
    extractable?: boolean,
    preferredAlgorithm?: string
  ) => Promise<PublicApiSecuritySigningKeyPair>;
  onGeneratedSigningKeyPair?: (
    keyPair: PublicApiSecuritySigningKeyPair,
    context: {
      sessionId: string | null;
      payload: PublicApiSecurityBootstrapPayload;
    }
  ) => void | Promise<void>;
  hasSigningKey?: () => Promise<boolean>;
  applyRemoteResolvedContextPayload?: (payload: PublicApiSecurityBootstrapPayload) => void;
};

export type ApplyPublicApiSecurityBootstrapOptions = {
  logPrefix: string;
  persistChatAuthSession?: boolean;
  persistServerEncryptionKey?: boolean;
};

export type CommitPublicApiSecurityBootstrapOptions = ApplyPublicApiSecurityBootstrapOptions & {
  signingKeyPair?: PublicApiSecuritySigningKeyPair | null;
  /** Exact local public key submitted for this handshake, including native-held keys. */
  clientSigningPublicKey?: string | null;
  encryptionKeyPair: PublicApiSecurityEncryptionKeyPair;
  authenticatedEmail?: string | null;
  clearExistingSession?: boolean;
  replacementFingerprint?: string;
  registeredDeviceFingerprint?: string;
};

export type PublicApiSecurityAuthenticationBody = {
  clientInstanceId: string;
  signingPublicKey: string;
  signingKeyAlgorithm?: string | null;
  encryptionPublicKey: string;
  encryptionKeyAlgorithm: 'ECDH-P256';
  enrollment?: RemoteClientEnrollmentRequest;
};

export type PublicApiSecurityAuthenticateAndCommitOptions =
  ApplyPublicApiSecurityBootstrapOptions & {
    clientInstanceId: string;
    authenticatedEmail?: string | null;
    clearExistingSession?: boolean;
    signingKeyExtractable?: boolean;
    /** Fingerprint from this account's authenticated device inventory for the exact target. */
    registeredDeviceFingerprint?: string;
    /** Entered from the original computer during explicit identity replacement. */
    replacementFingerprint?: string;
    /** Explicit human code pairing may establish a reusable browser client identity. */
    useSharedClientIdentity?: boolean;
    signingKeyPreferredAlgorithm?: string;
    externalSigningPublicKey?: string | null;
    externalSigningKeyAlgorithm?: string | null;
    request: (
      body: PublicApiSecurityAuthenticationBody,
      bootstrap: { requestNonce: string }
    ) => Promise<unknown>;
  };

export type PublicApiSecurityAuthenticationResult = {
  payload: PublicApiSecurityBootstrapPayload;
  bootstrap: PublicApiSecurityBootstrapResult;
};

export type PublicApiSecurityRuntimeContext = {
  getEncryptionStorageKey: () => string;
  getAuthenticatedEmail?: () => string | null | undefined;
  getAuthenticationScopeKey?: () => string;
  getRemoteSessionClientId?: () => string | null | undefined;
  getRemoteSessionToken?: () => string | null | undefined;
  getDeviceId?: () => string | null | undefined;
  isRemoteUserChat?: () => boolean;
};

const verifiedBootstrapPayloads = new WeakSet<object>();

const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const normalizeEmail = (...values: Array<unknown>): string | null => {
  for (const value of values) {
    const trimmed = readTrimmedString(value);
    if (trimmed) {
      return trimmed.toLowerCase();
    }
  }
  return null;
};

export const createRemoteBootstrapNonce = (): string =>
  remoteSessionBytesToBase64(crypto.getRandomValues(new Uint8Array(32)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const decryptFirstBootstrap = async (
  envelope: RemoteSessionEncryptedPayloadEnvelope,
  serverPublicKey: string,
  encryptionKeyPair: PublicApiSecurityEncryptionKeyPair
): Promise<unknown> => {
  if (!encryptionKeyPair.privateKey) {
    if (!isNativeRemoteSessionContext() || typeof window === 'undefined')
      throw new Error('Remote bootstrap private key is unavailable.');
    const bridge = (window as Window & { __AGLIT_MOBILE_CRYPTO_REQUEST__?: (request: unknown) => Promise<unknown> })
      .__AGLIT_MOBILE_CRYPTO_REQUEST__;
    if (typeof bridge !== 'function') throw new Error('Native bootstrap decryption is unavailable.');
    return bridge({ operation: 'decryptBootstrap', envelope,
      serverPublicKeyBase64: serverPublicKey,
      clientEncryptionPublicKeyBase64: encryptionKeyPair.publicKeyBase64 });
  }
  const serverKeyBytes = remoteSessionBase64ToBytes(serverPublicKey);
  const serverKey = await crypto.subtle.importKey('spki',
    serverKeyBytes.buffer.slice(serverKeyBytes.byteOffset, serverKeyBytes.byteOffset + serverKeyBytes.byteLength) as ArrayBuffer,
    { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const sharedSecret = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: serverKey }, encryptionKeyPair.privateKey, 256);
  const aesKey = await crypto.subtle.digest('SHA-256', sharedSecret);
  return decryptRemoteSessionPayload(new Uint8Array(aesKey), envelope);
};

export async function openPublicApiSecurityBootstrapResponse(
  outer: unknown,
  binding: RemoteBootstrapBinding,
  encryptionKeyPair: PublicApiSecurityEncryptionKeyPair
): Promise<PublicApiSecurityBootstrapPayload> {
  const opened = await openRemoteBootstrapEnvelope<Record<string, unknown>>(outer, binding,
    (envelope: RemoteSessionEncryptedPayloadEnvelope, serverPublicKey: string) =>
      decryptFirstBootstrap(envelope, serverPublicKey, encryptionKeyPair));
  const payload = opened as PublicApiSecurityBootstrapPayload;
  if (outer && typeof outer === 'object') transferPairedBootstrapAssociation(outer, payload);
  verifiedBootstrapPayloads.add(payload);
  return payload;
}

/** Decode and admit only a response authenticated by the current endpoint session. */
export async function decodeVerifiedEstablishedBootstrapResponse(
  response: Response,
  requestNonce: string,
  aesKeyBase64: string
): Promise<{ response: Response; payload: PublicApiSecurityBootstrapPayload }> {
  if (!response.ok || !aesKeyBase64) throw new Error('Verified established remote session required.');
  const decoded = await decodeRemoteHttpResponse(response, {
    requestNonce,
    binaryRepresentation: 'json',
    isEnvelope: isEncryptedEnvelope,
    decrypt: envelope => decryptPayloadWithAesKeyBase64(envelope, aesKeyBase64),
  });
  const payload: unknown = await decoded.clone().json();
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    throw new Error('Verified established remote session required.');
  verifiedBootstrapPayloads.add(payload);
  return { response: decoded, payload: payload as PublicApiSecurityBootstrapPayload };
}

export function readPublicApiSecurityBootstrapPayload(
  payload: PublicApiSecurityBootstrapPayload | null | undefined
): PublicApiSecurityBootstrapResult {
  const sessionToken = readTrimmedString(payload?.sessionToken);
  const authSessionId = readTrimmedString(payload?.authSessionId);
  const sessionId =
    readTrimmedString(payload?.remoteSessionId) ?? readTrimmedString(payload?.sessionId);
  const sessionOwnerToken = readTrimmedString(payload?.sessionOwnerToken);
  const authenticatedEmail = normalizeEmail(payload?.authenticatedEmail);
  const serverEncryptionPublicKey = readTrimmedString(payload?.serverEncryptionPublicKey);

  return {
    clientEnrollment: payload?.clientEnrollment,
    sessionToken,
    authSessionId,
    sessionId,
    sessionOwnerToken,
    authenticatedEmail,
    serverEncryptionPublicKey,
  };
}

const hasRequiredAuthenticatedBootstrapMaterial = (
  bootstrap: PublicApiSecurityBootstrapResult
): boolean =>
  Boolean(
    bootstrap.sessionToken &&
    bootstrap.sessionId &&
    bootstrap.authenticatedEmail &&
    bootstrap.serverEncryptionPublicKey
  );

class StaleAuthenticationScopeError extends Error {}

export function createPublicApiSecurityManager(bindings: PublicApiSecurityBindings) {
  let authenticateAndCommitInflight: Promise<PublicApiSecurityAuthenticationResult | null> | null =
    null;
  let authenticateAndCommitInflightScopeKey: string | null = null;
  let authenticationGeneration = 0;
  let signingOut: { scopeKey: string } | null = null;
  const beginSignOut = () => {
    const state = { scopeKey: getAuthenticationScopeKey() };
    signingOut = state;
    authenticationGeneration++;
    return () => { if (signingOut === state) signingOut = null; };
  };
  let runtimeContext: PublicApiSecurityRuntimeContext | null = null;
  const getAuthenticationScopeKey = (): string =>
    JSON.stringify([
      runtimeContext?.getEncryptionStorageKey() ?? null,
      runtimeContext?.getAuthenticationScopeKey?.() ?? null,
      normalizeEmail(runtimeContext?.getAuthenticatedEmail?.()),
      readTrimmedString(runtimeContext?.getRemoteSessionClientId?.()),
    ]);
  const captureAuthenticationScope = (forSignOut = false): (() => void) => {
    const scopeKey = getAuthenticationScopeKey();
    const generation = authenticationGeneration;
    return () => {
      if (getAuthenticationScopeKey() !== scopeKey ||
          (!forSignOut && (signingOut?.scopeKey === scopeKey || generation !== authenticationGeneration))) {
        throw new StaleAuthenticationScopeError('Remote authentication scope changed.');
      }
    };
  };

  const generateSigningKeyPair =
    bindings.generateSigningKeyPair ??
    ((extractable?: boolean, preferredAlgorithm?: string) =>
      generateKeyPair(
        extractable,
        preferredAlgorithm === 'Ed25519' || preferredAlgorithm === 'RSA-SHA256'
          ? preferredAlgorithm
          : undefined
      ));
  const storeSigningKeyPair =
    bindings.storeSigningKeyPair ??
    ((
      userEmail: string,
      privateKey: CryptoKey,
      publicKeyBase64: string,
      algorithm?: string | null
    ) =>
      storeKeyPair(
        userEmail,
        privateKey,
        publicKeyBase64,
        algorithm === 'Ed25519' || algorithm === 'RSA-SHA256' ? algorithm : undefined
      ));
  const hasStoredSigningKey = bindings.hasSigningKey ?? hasSigningKey;

  const configureRuntimeSecurity = (context: PublicApiSecurityRuntimeContext): void => {
    runtimeContext = context;
    configureRemoteSessionEncryptionRuntimeContext({
      getStorageKey: context.getEncryptionStorageKey,
    });
    configureRequestSigningRuntimeContext({
      getStorageKey: context.getEncryptionStorageKey,
      getRemoteSessionClientId: context.getRemoteSessionClientId,
      getRemoteSessionToken: context.getRemoteSessionToken,
      isRemoteUserChat: context.isRemoteUserChat,
    });
  };

  const verifyBootstrapIdentity = async (
    payload: PublicApiSecurityBootstrapPayload,
    clientEncryptionPublicKey?: string,
    clientSigningPublicKey?: string,
    assertCurrentScope = captureAuthenticationScope(),
    replacementFingerprint?: string,
    registeredDeviceFingerprint?: string
  ) => {
    const bootstrap = readPublicApiSecurityBootstrapPayload(payload);
    const deviceId = runtimeContext?.getDeviceId?.();
    const account = normalizeEmail(runtimeContext?.getAuthenticatedEmail?.());
    if (!account || (bootstrap.authenticatedEmail && bootstrap.authenticatedEmail !== account)) {
      throw new Error('Remote bootstrap account does not match the authenticated account.');
    }
    const identityScope = JSON.stringify([account, deviceId]);
    bootstrap.sessionToken ??= runtimeContext?.getRemoteSessionToken?.() ?? null;
    if (!bindings.verifyDeviceIdentity || !deviceId || !bootstrap.sessionToken || !bootstrap.sessionId || !bootstrap.serverEncryptionPublicKey) {
      throw new Error('Verified device identity is required before accepting remote keys.');
    }
    const encryptionPublic = clientEncryptionPublicKey ?? (await getEncryptionKeyInfo())?.publicKeyBase64;
    const signingPublic = clientSigningPublicKey ?? (await getSigningKeyInfo())?.publicKeyBase64;
    if (!encryptionPublic || !signingPublic) throw new Error('Local client key binding is unavailable.');
    assertCurrentScope();
    const verification = await bindings.verifyDeviceIdentity(payload, {
      identityScope, deviceId, authenticatedEmail: account, sessionId: bootstrap.sessionId, sessionToken: bootstrap.sessionToken,
      serverEncryptionPublicKey: bootstrap.serverEncryptionPublicKey,
      clientEncryptionPublicKey: encryptionPublic, clientSigningPublicKey: signingPublic,
    }, registeredDeviceFingerprint, replacementFingerprint);
    assertCurrentScope();
    return { ...verification, deviceIdentityProof: payload.deviceIdentityProof as DeviceIdentityProof };
  };

  // Publish only fields bound by the verified device transcript. Public account/owner tokens,
  // entitlements, and resolved context must come from their own authenticated authority.
  const publishBootstrap = (bootstrap: PublicApiSecurityBootstrapResult): void => {
    if (bootstrap.sessionToken) bindings.setRemoteSessionToken(bootstrap.sessionToken);
    if (bootstrap.sessionId) bindings.setRemoteSessionId(bootstrap.sessionId);
    bindings.onAuthenticatedBootstrapPublished?.(
      bootstrap,
      readTrimmedString(runtimeContext?.getRemoteSessionClientId?.())
    );
  };

  const applyBootstrapPayload = async (
    payload: PublicApiSecurityBootstrapPayload | null | undefined,
    options: ApplyPublicApiSecurityBootstrapOptions
  ): Promise<PublicApiSecurityBootstrapResult> => {
    const assertCurrentScope = captureAuthenticationScope();
    return runRemoteSessionCredentialUpdate(async () => {
    assertCurrentScope();
    const bootstrap = readPublicApiSecurityBootstrapPayload(payload);
    if (!payload) return bootstrap;
    // A failed public auth check may carry diagnostics, but never publishes credentials.
    if (!bootstrap.sessionToken && !bootstrap.sessionId && !bootstrap.serverEncryptionPublicKey && !bootstrap.authSessionId && !bootstrap.sessionOwnerToken) return bootstrap;
    if (!verifiedBootstrapPayloads.has(payload)) throw new Error('Verified remote bootstrap required.');
    const activeToken = runtimeContext?.getRemoteSessionToken?.();
    if (!activeToken || (bootstrap.sessionToken && bootstrap.sessionToken !== activeToken)) {
      throw new StaleAuthenticationScopeError('Established session was replaced.');
    }
    const assertTokenCurrent = () => {
      assertCurrentScope();
      if (runtimeContext?.getRemoteSessionToken?.() !== activeToken)
        throw new StaleAuthenticationScopeError('Established session was replaced.');
    };
    bootstrap.sessionToken ??= activeToken;
    bootstrap.authenticatedEmail ??= normalizeEmail(runtimeContext?.getAuthenticatedEmail?.());
    if (!hasRequiredAuthenticatedBootstrapMaterial(bootstrap)) throw new Error('Remote session bootstrap is missing authenticated key material.');
    Object.assign(bootstrap, await verifyBootstrapIdentity(payload, undefined, undefined, assertTokenCurrent));
    const encryptionPublic = (await getEncryptionKeyInfo())?.publicKeyBase64;
    assertTokenCurrent();
    if (!encryptionPublic) throw new Error('Local client key binding is unavailable.');
    await bindings.onAuthenticatedBootstrapCommitted?.(bootstrap, encryptionPublic);
    assertTokenCurrent();
    if (options.persistServerEncryptionKey !== false) {
      await setServerEncryptionPublicKey(bootstrap.serverEncryptionPublicKey!, { verifiedIdentity: true });
      assertTokenCurrent();
    }
    publishBootstrap(bootstrap);
    return bootstrap;
    });
  };

  const clearSessionState = (): void => {
    bindings.clearRemoteSessionToken();
    bindings.clearRemoteSessionId();
    // Replacing the endpoint session must preserve the separate public login.
    // Its authority is not supplied again by the signed device bootstrap.
  };

  const getReusableEncryptionKeyPair = async (
    logPrefix: string
  ): Promise<PublicApiSecurityEncryptionKeyPair | null> => {
    try {
      return await getStoredEncryptionKeyPair();
    } catch (error) {
      // A rejected native-vault identity must be repaired by its owner. Never
      // silently replace it with a browser key while mobile requests still use
      // the injected vault key.
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'no_encryption_key'
      ) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`${logPrefix} Failed to load stored remote encryption keypair:`, message);
      return null;
    }
  };

  const commitAuthenticatedBootstrap = async (
    payload: PublicApiSecurityBootstrapPayload,
    options: CommitPublicApiSecurityBootstrapOptions,
    assertCurrentScope = captureAuthenticationScope()
  ): Promise<PublicApiSecurityBootstrapResult> =>
    runRemoteSessionCredentialUpdate(async () => {
      assertCurrentScope();
      const bootstrap = readPublicApiSecurityBootstrapPayload(payload);
      const authenticatedEmail = normalizeEmail(
        options.authenticatedEmail,
        bootstrap.authenticatedEmail
      );
      const serverEncryptionPublicKey = bootstrap.serverEncryptionPublicKey;
      if (
        !bootstrap.sessionToken ||
        !bootstrap.sessionId ||
        !authenticatedEmail ||
        !serverEncryptionPublicKey
      ) {
        throw new Error('Remote session bootstrap is missing authenticated key material.');
      }

      const { commitReplacement, ...verifiedIdentity } = await verifyBootstrapIdentity(payload,
        options.encryptionKeyPair.publicKeyBase64,
        readTrimmedString(options.clientSigningPublicKey) ?? options.signingKeyPair?.publicKeyBase64,
        assertCurrentScope, options.replacementFingerprint, options.registeredDeviceFingerprint);
      Object.assign(bootstrap, verifiedIdentity);
      assertCurrentScope();
      await bindings.onAuthenticatedBootstrapCommitted?.(bootstrap, options.encryptionKeyPair.publicKeyBase64);
      assertCurrentScope();
      const storeOperations: Array<Promise<void>> = [
        storeEncryptionKeyPair(
          authenticatedEmail,
          options.encryptionKeyPair.privateKey,
          options.encryptionKeyPair.publicKeyBase64,
          {
            serverPublicKeyBase64: serverEncryptionPublicKey,
            verifiedIdentity: true,
          }
        ),
      ];
      if (options.signingKeyPair) {
        storeOperations.push(
          storeSigningKeyPair(
            authenticatedEmail,
            options.signingKeyPair.privateKey,
            options.signingKeyPair.publicKeyBase64,
            options.signingKeyPair.algorithm
          )
        );
      }
      await Promise.all(storeOperations);
      assertCurrentScope();

      commitReplacement?.();
      // Publish the replacement directly so concurrent requests cannot observe
      // an empty session between the old and newly verified credentials.
      if (options.clearExistingSession === true) clearSessionState();
      publishBootstrap(bootstrap);
      return bootstrap;
    });

  const authenticateAndCommitBootstrap = async (
    options: PublicApiSecurityAuthenticateAndCommitOptions
  ): Promise<PublicApiSecurityAuthenticationResult | null> => {
    const clientInstanceId = options.clientInstanceId.trim();
    if (signingOut?.scopeKey === getAuthenticationScopeKey()) return null;
    const scopeKey = JSON.stringify([
      clientInstanceId, getAuthenticationScopeKey(), options.replacementFingerprint, options.registeredDeviceFingerprint,
    ]);
    if (authenticateAndCommitInflight && authenticateAndCommitInflightScopeKey === scopeKey) {
      return authenticateAndCommitInflight;
    }

    authenticateAndCommitInflightScopeKey = scopeKey;
    const generation = ++authenticationGeneration;
    const assertCapturedScope = captureAuthenticationScope();
    const assertCurrentScope = () => {
      assertCapturedScope();
      if (generation !== authenticationGeneration) {
        throw new StaleAuthenticationScopeError('Remote authentication request was superseded.');
      }
    };
    const inflight = (async () => {
      await waitForRemoteSessionCredentialUpdate();
      assertCurrentScope();
      const externalSigningPublicKey = readTrimmedString(options.externalSigningPublicKey);
      const enrollmentDeviceId = runtimeContext?.getDeviceId?.();
      // A native document must bind its vault public keys, including its first pairing.
      // Shared browser enrollment must never create a second private identity here.
      const nativeContext = isNativeRemoteSessionContext();
      let enrollmentKeys = !nativeContext && !externalSigningPublicKey && enrollmentDeviceId
        ? await getRemoteClientEnrollmentKeys(enrollmentDeviceId,
          options.authenticatedEmail ?? runtimeContext?.getAuthenticatedEmail?.(), clientInstanceId) : null;
      const accountEmail = options.authenticatedEmail ?? runtimeContext?.getAuthenticatedEmail?.();
      if (!nativeContext && !enrollmentKeys && !externalSigningPublicKey && enrollmentDeviceId && accountEmail && options.useSharedClientIdentity === true)
        enrollmentKeys = await getOrCreateRemoteEnrollmentKeys(accountEmail, clientInstanceId);
      assertCurrentScope();
      const storedSigningKeyInfo = externalSigningPublicKey || enrollmentKeys ? null : await getSigningKeyInfo();
      assertCurrentScope();
      const signingKeyPair = enrollmentKeys?.signing ?? (
        externalSigningPublicKey || storedSigningKeyInfo
          ? null
          : await generateSigningKeyPair(
              options.signingKeyExtractable,
              options.signingKeyPreferredAlgorithm
            ));
      assertCurrentScope();
      const storedEncryptionKeyPair = await getReusableEncryptionKeyPair(options.logPrefix);
      assertCurrentScope();
      const encryptionKeyPair = enrollmentKeys?.encryption ?? storedEncryptionKeyPair ?? (await generateEncryptionKeyPair());
      assertCurrentScope();
      // Verify the response against the exact key sent, rather than re-reading
      // browser storage: native-held keys need not exist in that storage.
      const clientSigningPublicKey = externalSigningPublicKey ??
        readTrimmedString(storedSigningKeyInfo?.publicKeyBase64) ??
        readTrimmedString(signingKeyPair?.publicKeyBase64);
      if (!clientSigningPublicKey) throw new Error('Local client key binding is unavailable.');
      const externalKeyInfo = externalSigningPublicKey && !readTrimmedString(options.externalSigningKeyAlgorithm)
        ? await getSigningKeyInfo() : null;
      const authBody: PublicApiSecurityAuthenticationBody = {
        clientInstanceId,
        signingPublicKey: clientSigningPublicKey,
        signingKeyAlgorithm: externalSigningPublicKey
          ? (readTrimmedString(options.externalSigningKeyAlgorithm) ??
              (externalKeyInfo?.publicKeyBase64 === externalSigningPublicKey ? externalKeyInfo.algorithm : null))
          : (storedSigningKeyInfo?.algorithm ?? signingKeyPair?.algorithm ?? null),
        encryptionPublicKey: encryptionKeyPair.publicKeyBase64,
        encryptionKeyAlgorithm: 'ECDH-P256',
      };
      if (enrollmentDeviceId) {
        const enrollment = await prepareRemoteClientEnrollment(enrollmentDeviceId,
          options.authenticatedEmail ?? runtimeContext?.getAuthenticatedEmail?.(), authBody, enrollmentKeys?.signing.privateKey);
        if (enrollment) authBody.enrollment = enrollment;
      }
      assertCurrentScope();
      const requestNonce = createRemoteBootstrapNonce();
      const outer = await options.request(authBody, { requestNonce });
      assertCurrentScope();
      if (!outer) {
        return null;
      }
      if (!isRemoteBootstrapEnvelope(outer)) {
        const unsealed = typeof outer === 'object' ? outer as Record<string, unknown> : null;
        if (unsealed && (unsealed.authenticated === true ||
            unsealed.bootstrapVersion !== undefined || unsealed.envelope !== undefined ||
            unsealed.sessionToken !== undefined || unsealed.sessionId !== undefined ||
            unsealed.serverEncryptionPublicKey !== undefined))
          throw new Error('Encrypted remote bootstrap required.');
        return null;
      }
      const deviceId = runtimeContext?.getDeviceId?.();
      const authenticatedEmail = normalizeEmail(runtimeContext?.getAuthenticatedEmail?.(), options.authenticatedEmail);
      if (!deviceId || !authenticatedEmail) throw new Error('Remote bootstrap scope is unavailable.');
      const payload = await openPublicApiSecurityBootstrapResponse(outer, {
        requestNonce, httpStatus: 200, path: '/remote-access/api/auth', deviceId,
        authenticatedEmail, clientEncryptionPublicKey: encryptionKeyPair.publicKeyBase64,
        clientSigningPublicKey,
      }, encryptionKeyPair);
      assertCurrentScope();

      const requestedBootstrap = readPublicApiSecurityBootstrapPayload(payload);
      if (!hasRequiredAuthenticatedBootstrapMaterial(requestedBootstrap)) {
        console.warn(
          `${options.logPrefix} Ignoring authenticated remote session response without bootstrap material`,
          {
            hasSessionToken: Boolean(requestedBootstrap.sessionToken),
            hasSessionId: Boolean(requestedBootstrap.sessionId),
            hasAuthenticatedEmail: Boolean(requestedBootstrap.authenticatedEmail),
            hasServerEncryptionPublicKey: Boolean(requestedBootstrap.serverEncryptionPublicKey),
          }
        );
        return null;
      }

      const bootstrap = await commitAuthenticatedBootstrap(
        payload,
        {
          logPrefix: options.logPrefix,
          persistChatAuthSession: options.persistChatAuthSession,
          persistServerEncryptionKey: options.persistServerEncryptionKey,
          authenticatedEmail: options.authenticatedEmail,
          clearExistingSession: options.clearExistingSession,
          replacementFingerprint: options.replacementFingerprint,
          registeredDeviceFingerprint: options.registeredDeviceFingerprint,
          clientSigningPublicKey,
          signingKeyPair,
          encryptionKeyPair,
        },
        assertCurrentScope
      );
      assertCurrentScope();
      if (signingKeyPair) {
        await bindings.onGeneratedSigningKeyPair?.(signingKeyPair, {
          sessionId: bootstrap.sessionId,
          payload,
        });
      }
      assertCurrentScope();
      return { payload, bootstrap };
    })()
      .catch(error => {
        if (error instanceof StaleAuthenticationScopeError) {
          return null;
        }
        throw error;
      })
      .finally(() => {
        if (authenticateAndCommitInflight === inflight) {
          authenticateAndCommitInflight = null;
          authenticateAndCommitInflightScopeKey = null;
        }
      });
    authenticateAndCommitInflight = inflight;
    return inflight;
  };

  return {
    applyBootstrapPayload,
    beginSignOut,
    authenticateAndCommitBootstrap,
    clearCredentialState: async (): Promise<void> => {
      const assertScope = captureAuthenticationScope(true);
      authenticationGeneration++;
      await runRemoteSessionCredentialUpdate(async () => {
        assertScope();
        clearDerivedKeyCache();
        await Promise.all([deleteSigningKey(), clearEncryptionKey()]);
        assertScope();
        clearSessionState();
        bindings.clearPublicChatAuthSessionId();
      });
    },
    clearSessionState,
    commitAuthenticatedBootstrap,
    configureRuntimeSecurity,
    getAuthenticationScopeKey,
    captureRemoteSessionCrypto,
    clearDerivedKeyCache,
    clearEncryptionKey,
    decryptBinary,
    decryptPayload,
    decryptPayloadWithAesKeyBase64,
    encryptBinary,
    encryptPayload,
    encryptPayloadWithSealedContent,
    generateEncryptionKeyPair,
    getDerivedAesKeyBase64,
    getEncryptionKeyInfo,
    getSigningHeaders,
    getSigningKeyInfo,
    getStoredServerPublicKey,
    hasEncryptionKey,
    hasSigningKey: hasStoredSigningKey,
    importAndStoreSigningKeyPair: importAndStoreKeyPair,
    isE2EEncryptionReady,
    isEncryptedEnvelope,
    setServerEncryptionPublicKey,
    signUrl,
    storeEncryptionKeyPair,
    tryGetDerivedAesKeyBase64,
    urlNeedsSigning,
    waitForCredentialUpdate: waitForRemoteSessionCredentialUpdate,
  };
}

export type { EncryptedPayloadEnvelope };
