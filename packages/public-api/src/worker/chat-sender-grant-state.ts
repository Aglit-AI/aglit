import type { ChatSenderGrant } from '@aglit-ai/crypto/chat-sender-proof';

type GrantScope = Pick<ChatSenderGrant, 'accountId' | 'teamId' | 'deviceId' | 'employeeId' | 'chatId'>;

export type ChatSenderGrantOperation = GrantScope & (
  | { action: 'issue'; keyFingerprint: string; expected: Pick<ChatSenderGrant, 'grantId' | 'revokedAt'> | null }
  | { action: 'read' }
  | { action: 'revoke'; grantId: string }
);

interface GrantTransaction {
  get<Result>(key: string): Promise<Result | undefined>;
  put(key: string, value: ChatSenderGrant): Promise<void>;
}

interface GrantStorage extends GrantTransaction {
  transaction<Result>(run: (transaction: GrantTransaction) => Promise<Result>): Promise<Result>;
}

const lifetimeMs = 30 * 24 * 60 * 60 * 1000;
const validId = (value: string) => typeof value === 'string' && value.length <= 128 &&
  value.trim() === value && /^[^\u0000-\u001f\u007f]+$/.test(value);

export async function runChatSenderGrantOperation(
  storage: GrantStorage,
  operation: ChatSenderGrantOperation,
): Promise<ChatSenderGrant | null> {
  const { accountId, teamId, deviceId, employeeId, chatId } = operation;
  if (![accountId, teamId, deviceId, employeeId, chatId].every(validId)) throw new Error('Invalid chat sender grant scope');
  const key = `chat-sender-grant:${JSON.stringify([accountId, teamId, deviceId, employeeId, chatId])}`;
  if (operation.action === 'read') return await storage.get<ChatSenderGrant>(key) ?? null;

  if (operation.action === 'revoke') {
    return storage.transaction(async transaction => {
      const current = await transaction.get<ChatSenderGrant>(key);
      if (!current || current.grantId !== operation.grantId) return null;
      if (current.revokedAt !== null) return current;
      const revoked = { ...current, revokedAt: Date.now() };
      await transaction.put(key, revoked);
      return revoked;
    });
  }

  if (operation.action !== 'issue' || typeof operation.keyFingerprint !== 'string' ||
    !/^[a-f0-9]{64}$/.test(operation.keyFingerprint)) {
    throw new Error('Invalid chat sender grant operation');
  }
  const { keyFingerprint } = operation;
  const grantId = crypto.randomUUID();
  return storage.transaction(async transaction => {
    const current = await transaction.get<ChatSenderGrant>(key);
    const issuedAt = Date.now();
    if (current?.keyFingerprint === keyFingerprint && current.revokedAt === null && current.expiresAt > issuedAt) {
      return current;
    }
    if (current ? operation.expected?.grantId !== current.grantId ||
      operation.expected.revokedAt !== current.revokedAt : operation.expected !== null) return null;
    const grant: ChatSenderGrant = {
      grantId, accountId, teamId, deviceId, employeeId, chatId, keyFingerprint,
      issuedAt, expiresAt: issuedAt + lifetimeMs, revokedAt: null,
    };
    await transaction.put(key, grant);
    return grant;
  });
}
