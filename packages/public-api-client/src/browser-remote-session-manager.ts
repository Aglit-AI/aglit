import type { ExpectedDeviceIdentity, DeviceIdentityProof } from '@aglit-ai/crypto/device-identity';
import {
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
  aglitAccess?: unknown;
  workspaceId?: unknown;
  deviceId?: unknown;
  resolvedAgentId?: unknown;
  resolvedAgentName?: unknown;
  resolvedAgentShortDescription?: unknown;
  resolvedAgentExamplePhrases?: unknown;
};

export type PublicApiSecurityBootstrapResult = {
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
};

export type PublicApiSecurityAuthenticateAndCommitOptions =
  ApplyPublicApiSecurityBootstrapOptions & {
    clientInstanceId: string;
    authenticatedEmail?: string | null;
    clearExistingSession?: boolean;
    signingKeyExtractable?: boolean;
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
    clientSigningPublicKey?: string
  ) => {
    const bootstrap = readPublicApiSecurityBootstrapPayload(payload);
    const deviceId = runtimeContext?.getDeviceId?.();
    bootstrap.sessionToken ??= runtimeContext?.getRemoteSessionToken?.() ?? null;
    if (!bindings.verifyDeviceIdentity || !deviceId || !bootstrap.sessionToken || !bootstrap.sessionId || !bootstrap.serverEncryptionPublicKey) {
      throw new Error('Verified device identity is required before accepting remote keys.');
    }
    const encryptionPublic = clientEncryptionPublicKey ?? (await getEncryptionKeyInfo())?.publicKeyBase64;
    const signingPublic = clientSigningPublicKey ?? (await getSigningKeyInfo())?.publicKeyBase64;
    if (!encryptionPublic || !signingPublic) throw new Error('Local client key binding is unavailable.');
    const verification = await bindings.verifyDeviceIdentity(payload, {
      deviceId, sessionId: bootstrap.sessionId, sessionToken: bootstrap.sessionToken,
      serverEncryptionPublicKey: bootstrap.serverEncryptionPublicKey,
      clientEncryptionPublicKey: encryptionPublic, clientSigningPublicKey: signingPublic,
    });
    return { ...verification, deviceIdentityProof: payload.deviceIdentityProof as DeviceIdentityProof };
  };

  const applyBootstrapPayload = async (
    payload: PublicApiSecurityBootstrapPayload | null | undefined,
    options: ApplyPublicApiSecurityBootstrapOptions
  ): Promise<PublicApiSecurityBootstrapResult> => {
    const bootstrap = readPublicApiSecurityBootstrapPayload(payload);
    if (bootstrap.serverEncryptionPublicKey && payload) {
      Object.assign(bootstrap, await verifyBootstrapIdentity(payload));
    }
    const sessionOwnerSessionId =
      readTrimmedString(payload?.sessionOwnerSessionId) ?? bootstrap.sessionId;

    if (bootstrap.sessionToken) {
      bindings.setRemoteSessionToken(bootstrap.sessionToken);
    }
    if (bootstrap.sessionId) {
      bindings.setRemoteSessionId(bootstrap.sessionId);
    }
    if (bootstrap.authenticatedEmail) {
      bindings.setRemoteUserEmail(bootstrap.authenticatedEmail);
    }
    if (bootstrap.authSessionId && options.persistChatAuthSession !== false) {
      bindings.setPublicChatAuthSessionId(bootstrap.authSessionId);
    }
    if (sessionOwnerSessionId && bootstrap.sessionOwnerToken) {
      bindings.setPublicChatSessionOwnerToken(sessionOwnerSessionId, bootstrap.sessionOwnerToken);
    }
    if (payload && typeof payload === 'object') {
      bindings.applyRemoteResolvedContextPayload?.(payload);
      if (payload.aglitAccess) {
        bindings.applyWorkspaceAccessPayload?.(payload.aglitAccess);
      }
    }

    if (bootstrap.serverEncryptionPublicKey && options.persistServerEncryptionKey !== false) {
      try {
        await setServerEncryptionPublicKey(bootstrap.serverEncryptionPublicKey, { verifiedIdentity: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `${options.logPrefix} Failed to persist server encryption key during auth bootstrap:`,
          message
        );
        throw error;
      }
    }

    return bootstrap;
  };

  const clearSessionState = (): void => {
    bindings.clearRemoteSessionToken();
    bindings.clearRemoteSessionId();
    bindings.clearPublicChatAuthSessionId();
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
        options.encryptionKeyPair.publicKeyBase64, options.signingKeyPair?.publicKeyBase64));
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

      await bindings.onAuthenticatedBootstrapCommitted?.(bootstrap, options.encryptionKeyPair.publicKeyBase64);
      assertCurrentScope();
      if (options.clearExistingSession !== false) {
        clearSessionState();
      }

      const committed = await applyBootstrapPayload(payload, {
        logPrefix: options.logPrefix,
        persistChatAuthSession: options.persistChatAuthSession,
        persistServerEncryptionKey: true,
      });
      assertCurrentScope();
      return { ...committed, deviceIdentityProof: bootstrap.deviceIdentityProof,
        verifiedIdentityFingerprint: bootstrap.verifiedIdentityFingerprint,
        identityVerifiedByUser: bootstrap.identityVerifiedByUser };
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
      const storedSigningKeyInfo = externalSigningPublicKey ? null : await getSigningKeyInfo();
      assertCurrentScope();
      const signingKeyPair =
        externalSigningPublicKey || storedSigningKeyInfo
          ? null
          : await generateSigningKeyPair(
              options.signingKeyExtractable,
              options.signingKeyPreferredAlgorithm
            );
      assertCurrentScope();
      const storedEncryptionKeyPair = await getReusableEncryptionKeyPair(options.logPrefix);
      assertCurrentScope();
      const encryptionKeyPair = storedEncryptionKeyPair ?? (await generateEncryptionKeyPair());
      assertCurrentScope();
      const payload = await options.request({
        clientInstanceId,
        signingPublicKey:
          externalSigningPublicKey ??
          storedSigningKeyInfo?.publicKeyBase64 ??
          signingKeyPair?.publicKeyBase64 ??
          '',
        signingKeyAlgorithm: externalSigningPublicKey
          ? readTrimmedString(options.externalSigningKeyAlgorithm)
          : (storedSigningKeyInfo?.algorithm ?? signingKeyPair?.algorithm ?? null),
        encryptionPublicKey: encryptionKeyPair.publicKeyBase64,
        encryptionKeyAlgorithm: 'ECDH-P256',
      });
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
      clearDerivedKeyCache();
      await Promise.all([deleteSigningKey(), clearEncryptionKey()]);
    },
    clearSessionState,
    commitAuthenticatedBootstrap,
    configureRuntimeSecurity,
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
