import type { ChatSenderRegistration, SignedChatSenderEvent } from '@aglit-ai/crypto/chat-sender-proof';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { ChatSenderGrantStore } from './chat-sender-grant-store';

type ChatTarget = Readonly<{ teamId: string; employeeId: string; chatId: string }>;

export async function signLocalChatSender(input: {
  storage: FileStorageManager;
  ownerAccountId: string;
  deviceId: string;
  grantId: string;
  target: ChatTarget;
  clientMessageId: string;
  message: string;
  resolveCurrentIdentity(target: ChatTarget, deviceId: string): Promise<{
    accountId: string;
    registration: ChatSenderRegistration;
  } | null>;
}): Promise<SignedChatSenderEvent | null> {
  const { storage, ownerAccountId, deviceId, grantId, target, clientMessageId, message, resolveCurrentIdentity } = input;
  return new ChatSenderGrantStore(storage.userDataPath).signForEnrolledDesktop({
    grantId,
    target,
    localDeviceId: deviceId,
    clientMessageId,
    acceptedMessage: message,
    readSignedInSession: async () => {
      const account = await currentModelOwner(storage).catch(() => null);
      return account?.ownerId === ownerAccountId && account.sessionId
        ? { accountId: account.ownerId, sessionId: account.sessionId }
        : null;
    },
    resolveCurrentIdentity,
  });
}
