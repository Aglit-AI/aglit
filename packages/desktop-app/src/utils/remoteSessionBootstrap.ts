import {
  setPublicChatAuthSessionId,
  setRemoteSessionId,
  setRemoteSessionToken,
  setRemoteUserEmail,
} from '../config/api';
import { applyWorkspaceAccessPayload } from '../stores/workspaceAccessStore';
import { setServerEncryptionPublicKey } from './requestEncryption';

type RemoteSessionBootstrapPayload = {
  sessionToken?: unknown;
  sessionId?: unknown;
  remoteSessionId?: unknown;
  authenticatedEmail?: unknown;
  serverEncryptionPublicKey?: unknown;
  aglitAccess?: unknown;
};

type ApplyRemoteSessionBootstrapOptions = {
  logPrefix: string;
  persistChatAuthSession?: boolean;
};

const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

export const applyRemoteSessionBootstrapPayload = async (
  payload: RemoteSessionBootstrapPayload | null | undefined,
  options: ApplyRemoteSessionBootstrapOptions
): Promise<{
  sessionToken: string | null;
  sessionId: string | null;
  authenticatedEmail: string | null;
  serverEncryptionPublicKey: string | null;
}> => {
  const sessionToken = readTrimmedString(payload?.sessionToken);
  const sessionId =
    readTrimmedString(payload?.remoteSessionId) ?? readTrimmedString(payload?.sessionId);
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
  if (payload && typeof payload === 'object' && 'aglitAccess' in payload) {
    applyWorkspaceAccessPayload(payload.aglitAccess);
  }

  if (serverEncryptionPublicKey) {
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
    authenticatedEmail,
    serverEncryptionPublicKey,
  };
};
