import { isNativeRemoteSessionContext } from './browser-native-bootstrap';
import type { ExpectedDeviceIdentity, DeviceIdentityProof } from '@aglit-ai/crypto/device-identity';
import { prepareRemoteClientEnrollment, getRemoteClientEnrollmentKeys, getOrCreateRemoteEnrollmentKeys } from './browser-device-identity';
import type { RemoteClientEnrollmentRequest } from '@aglit-ai/crypto/remote-client-enrollment';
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
  clientEnrollment?: unknown;
  aglitAccess?: unknown;
  workspaceId?: unknown;
  deviceId?: unknown;
  resolvedAgentId?: unknown;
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
  verifyDeviceIdentity?: (payload: PublicApiSecurityBootstrapPayload, expected: ExpectedDeviceIdentity) => Promise<{
    verifiedIdentityFingerprint: string; identityVerifiedByUser: boolean;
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
  applyWorkspaceAccessPayload?: (payload: unknown) => void;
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
    /** Explicit human code pairing may establish a reusable browser client identity. */
    useSharedClientIdentity?: boolean;
    signingKeyPreferredAlgorithm?: string;
    externalSigningPublicKey?: string | null;
    externalSigningKeyAlgorithm?: string | null;
    request: (
      body: PublicApiSecurityAuthenticationBody
    ) => Promise<PublicApiSecurityBootstrapPayload | null | undefined>;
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
  let runtimeContext: PublicApiSecurityRuntimeContext | null = null;
  const getAuthenticationScopeKey = (): string =>
    JSON.stringify([
      runtimeContext?.getEncryptionStorageKey() ?? null,
      runtimeContext?.getAuthenticationScopeKey?.() ?? null,
      normalizeEmail(runtimeContext?.getAuthenticatedEmail?.()),
      readTrimmedString(runtimeContext?.getRemoteSessionClientId?.()),
    ]);
  const captureAuthenticationScope = (): (() => void) => {
    const scopeKey = getAuthenticationScopeKey();
    return () => {
      if (getAuthenticationScopeKey() !== scopeKey) {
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
    assertCurrentScope = captureAuthenticationScope()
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
    });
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
    bootstrap.sessionToken ??= runtimeContext?.getRemoteSessionToken?.() ?? null;
    bootstrap.authenticatedEmail ??= normalizeEmail(runtimeContext?.getAuthenticatedEmail?.());
    if (!hasRequiredAuthenticatedBootstrapMaterial(bootstrap)) throw new Error('Remote session bootstrap is missing authenticated key material.');
    Object.assign(bootstrap, await verifyBootstrapIdentity(payload, undefined, undefined, assertCurrentScope));
    const encryptionPublic = (await getEncryptionKeyInfo())?.publicKeyBase64;
    assertCurrentScope();
    if (!encryptionPublic) throw new Error('Local client key binding is unavailable.');
    await bindings.onAuthenticatedBootstrapCommitted?.(bootstrap, encryptionPublic);
    assertCurrentScope();
    if (options.persistServerEncryptionKey !== false) {
      await setServerEncryptionPublicKey(bootstrap.serverEncryptionPublicKey!, { verifiedIdentity: true });
      assertCurrentScope();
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

      Object.assign(bootstrap, await verifyBootstrapIdentity(payload,
        options.encryptionKeyPair.publicKeyBase64,
        readTrimmedString(options.clientSigningPublicKey) ?? options.signingKeyPair?.publicKeyBase64,
        assertCurrentScope));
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

      if (options.clearExistingSession !== false) clearSessionState();
      publishBootstrap(bootstrap);
      return bootstrap;
    });

  const authenticateAndCommitBootstrap = async (
    options: PublicApiSecurityAuthenticateAndCommitOptions
  ): Promise<PublicApiSecurityAuthenticationResult | null> => {
    const clientInstanceId = options.clientInstanceId.trim();
    const scopeKey = JSON.stringify([clientInstanceId, getAuthenticationScopeKey()]);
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
      const payload = await options.request(authBody);
      assertCurrentScope();
      if (!payload || (payload as { authenticated?: unknown }).authenticated !== true) {
        return null;
      }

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
    authenticateAndCommitBootstrap,
    clearCredentialState: async (): Promise<void> => {
      clearSessionState();
      bindings.clearPublicChatAuthSessionId();
      clearDerivedKeyCache();
      await Promise.all([deleteSigningKey(), clearEncryptionKey()]);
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
