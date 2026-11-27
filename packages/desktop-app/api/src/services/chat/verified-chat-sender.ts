import { createHash } from 'node:crypto';
import { createAuthenticatedUserAuthor, type AuthenticatedUserAuthor } from './message-sender-context';

type VerifiedChatSender = Readonly<{
  author: AuthenticatedUserAuthor;
  deviceName: string;
  employeeId: string;
  sessionId: string;
  clientMessageId: string;
  messageDigest: string;
}>;

const receipts = new WeakMap<object, VerifiedChatSender>();
const digestMessage = (message: string) => createHash('sha256').update(message, 'utf8').digest('hex');

export function createVerifiedChatSenderReceipt(input: {
  email: string;
  userName?: string;
  deviceName: string;
  employeeId: string;
  sessionId: string;
  clientMessageId: string;
  message: string;
}): object | null {
  const author = createAuthenticatedUserAuthor(input.email, input.userName);
  if (!author || !input.deviceName.trim() || !input.employeeId || !input.sessionId || !input.clientMessageId || !input.message) return null;
  const receipt = Object.freeze({});
  receipts.set(receipt, Object.freeze({
    author: Object.freeze(author), deviceName: input.deviceName,
    employeeId: input.employeeId, sessionId: input.sessionId,
    clientMessageId: input.clientMessageId,
    messageDigest: digestMessage(input.message),
  }));
  return receipt;
}

export function readVerifiedChatSenderReceipt(
  receipt: unknown, employeeId: string, sessionId: string | undefined, clientMessageId: string | undefined,
  message: string | undefined
) {
  if (typeof receipt !== 'object' || receipt === null || typeof message !== 'string') return null;
  const sender = receipts.get(receipt);
  return sender && sender.employeeId === employeeId && sender.sessionId === sessionId &&
    sender.clientMessageId === clientMessageId && sender.messageDigest === digestMessage(message) ? sender : null;
}
