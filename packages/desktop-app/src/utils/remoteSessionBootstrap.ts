import {
  setPublicChatAuthSessionId,
  setPublicChatSessionOwnerToken,
  setRemoteSessionId,
  setRemoteSessionToken,
  setRemoteUserEmail,
} from '../config/api';
import { applyRemoteResolvedContextPayload } from '../stores/remoteResolvedContextStore';
import { applyWorkspaceAccessPayload } from '../stores/workspaceAccessStore';
import { setServerEncryptionPublicKey } from './requestEncryption';

type RemoteSessionBootstrapPayload = {
  sessionToken?: unknown;
  sessionId?: unknown;
  remoteSessionId?: unknown;
  sessionOwnerSessionId?: unknown;
  sessionOwnerToken?: unknown;
  authenticatedEmail?: unknown;
  serverEncryptionPublicKey?: unknown;
  aglitAccess?: unknown;
  workspaceId?: unknown;
  deviceId?: unknown;
  resolvedAgentId?: unknown;
  resolvedAgentName?: unknown;
  resolvedAgentShortDescription?: unknown;
  resolvedAgentExamplePhrases?: unknown;
};

type ApplyRemoteSessionBootstrapOptions = {
  logPrefix: string;
  persistChatAuthSession?: boolean;
  persistServerEncryptionKey?: boolean;
};

const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

export const applyRemoteSessionBootstrapPayload = async (
  payload: RemoteSessionBootstrapPayload | null | undefined,
  options: ApplyRemoteSessionBootstrapOptions
): Promise<{
  sessionToken: string | null;
  sessionId: string | null;
  sessionOwnerToken: string | null;
  authenticatedEmail: string | null;
  serverEncryptionPublicKey: string | null;
}> => {
  const sessionToken = readTrimmedString(payload?.sessionToken);
  const sessionId =
    readTrimmedString(payload?.remoteSessionId) ?? readTrimmedString(payload?.sessionId);
  const sessionOwnerSessionId = readTrimmedString(payload?.sessionOwnerSessionId) ?? sessionId;
  const sessionOwnerToken = readTrimmedString(payload?.sessionOwnerToken);
  const authenticatedEmail = readTrimmedString(payload?.authenticatedEmail)?.toLowerCase() ?? null;
  const serverEncryptionPublicKey = readTrimmedString(payload?.serverEncryptionPublicKey);
  if (sessionToken) {
    setRemoteSessionToken(sessionToken);
  }
  if (sessionId) {
    setRemoteSessionId(sessionId);
  }
  if (authenticatedEmail) {
    setRemoteUserEmail(authenticatedEmail);
  }
  if (sessionId && options.persistChatAuthSession) {
    setPublicChatAuthSessionId(sessionId);
  }
  if (sessionOwnerSessionId && sessionOwnerToken) {
    setPublicChatSessionOwnerToken(sessionOwnerSessionId, sessionOwnerToken);
  }
  if (payload && typeof payload === 'object') {
    applyRemoteResolvedContextPayload(payload);
    if (payload.aglitAccess) {
      applyWorkspaceAccessPayload(payload.aglitAccess);
    }
  }

  if (serverEncryptionPublicKey && options.persistServerEncryptionKey !== false) {
    try {
      await setServerEncryptionPublicKey(serverEncryptionPublicKey);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `${options.logPrefix} Failed to persist server encryption key during auth bootstrap:`,
        message
      );
    }
  }

  return {
    sessionToken,
    sessionId,
    sessionOwnerToken,
    authenticatedEmail,
    serverEncryptionPublicKey,
  };
};
