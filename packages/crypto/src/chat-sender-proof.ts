import { deviceIdentityFingerprint } from './device-identity';

export type ChatSenderBinding = Readonly<{
  grantId: string;
  accountId: string;
  teamId: string;
  deviceId: string;
  keyFingerprint: string;
  employeeId: string;
  chatId: string;
}>;

export type ChatSenderEvent = ChatSenderBinding & Readonly<{
  clientMessageId: string;
  contentHash: string;
  issuedAt: number;
}>;

export type SignedChatSenderEvent = Readonly<{
  event: ChatSenderEvent;
  signature: string;
}>;

export type ChatSenderGrant = ChatSenderBinding & Readonly<{
  issuedAt: number;
  expiresAt: number;
  revokedAt: number | null;
}>;

export type ChatSenderVerification = Readonly<{
  grant: ChatSenderGrant;
  enrolledPublicKey: string;
  enrolledKeyAlgorithm: 'Ed25519' | 'RSA-SHA256';
  currentOwnerAccountId: string;
  teamId: string;
  employeeId: string;
  chatId: string;
  clientMessageId: string;
  acceptedMessage: string;
}>;

export type ChatSenderRegistration = Readonly<{
  accountId: string;
  teamId: string;
  deviceId: string;
  publicKey: string;
  keyAlgorithm: ChatSenderVerification['enrolledKeyAlgorithm'];
  revokedAt: number | null;
}>;

export type RegisteredChatSenderVerification = Omit<ChatSenderVerification,
  'enrolledPublicKey' | 'enrolledKeyAlgorithm'> & Readonly<{
  registration: ChatSenderRegistration;
}>;

const maxEventAgeMs = 300_000;
const maxFutureSkewMs = 30_000;
const encoder = new TextEncoder();
const digestPattern = /^[a-f0-9]{64}$/;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 256 && value.trim() === value && /^[^\u0000-\u001f\u007f]+$/.test(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || value.length > 16_384 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error('Invalid chat sender proof encoding');
  }
  const decoded = atob(value);
  if (btoa(decoded) !== value) throw new Error('Invalid chat sender proof encoding');
  return Uint8Array.from(decoded, char => char.charCodeAt(0));
}

export function chatSenderEventData(event: ChatSenderEvent): string {
  const fields = [event.grantId, event.accountId, event.teamId, event.deviceId,
    event.employeeId, event.chatId, event.clientMessageId];
  if (!fields.every(validId) || typeof event.keyFingerprint !== 'string' || !digestPattern.test(event.keyFingerprint) ||
    typeof event.contentHash !== 'string' || !digestPattern.test(event.contentHash) ||
    !Number.isSafeInteger(event.issuedAt) || event.issuedAt <= 0) {
    throw new Error('Invalid chat sender event');
  }
  return JSON.stringify(['aglit-chat-sender-v1', ...fields, event.keyFingerprint, event.contentHash, event.issuedAt]);
}

export function parseSignedChatSenderEvent(value: unknown): SignedChatSenderEvent | null {
  if (!isRecord(value) || Object.keys(value).length !== 2 || !isRecord(value.event) ||
    Object.keys(value.event).length !== 10 || typeof value.signature !== 'string') return null;
  const { grantId, accountId, teamId, deviceId, keyFingerprint, employeeId, chatId,
    clientMessageId, contentHash, issuedAt } = value.event;
  if (!validId(grantId) || !validId(accountId) || !validId(teamId) || !validId(deviceId) ||
    !validId(employeeId) || !validId(chatId) || !validId(clientMessageId) ||
    typeof keyFingerprint !== 'string' || typeof contentHash !== 'string' || typeof issuedAt !== 'number') return null;
  const event = { grantId, accountId, teamId, deviceId, keyFingerprint, employeeId, chatId,
    clientMessageId, contentHash, issuedAt };
  try {
    chatSenderEventData(event);
    decodeBase64(value.signature);
    return Object.freeze({ event: Object.freeze(event), signature: value.signature });
  } catch {
    return null;
  }
}

export async function chatSenderContentHash(acceptedMessage: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(acceptedMessage));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function signChatSenderEvent(
  binding: ChatSenderBinding,
  clientMessageId: string,
  acceptedMessage: string,
  signWithEnrolledKey: (canonicalEvent: string) => Promise<string>,
  issuedAt = Date.now()
): Promise<SignedChatSenderEvent> {
  const event: ChatSenderEvent = Object.freeze({
    ...binding,
    clientMessageId,
    contentHash: await chatSenderContentHash(acceptedMessage),
    issuedAt,
  });
  const signature = await signWithEnrolledKey(chatSenderEventData(event));
  decodeBase64(signature);
  return { event, signature };
}

export async function verifyRegisteredChatSender(
  input: unknown,
  expected: RegisteredChatSenderVerification,
  now = Date.now()
): Promise<ChatSenderBinding | null> {
  const proof = parseSignedChatSenderEvent(input);
  if (!proof) return null;
  const { registration, grant } = expected;
  if (registration.revokedAt !== null || registration.accountId !== expected.currentOwnerAccountId ||
    registration.teamId !== expected.teamId || registration.deviceId !== grant.deviceId) return null;
  if (!await verifyChatSenderProof(proof.event, proof.signature, {
    ...expected,
    enrolledPublicKey: registration.publicKey,
    enrolledKeyAlgorithm: registration.keyAlgorithm,
  }, now)) return null;
  const { grantId, accountId, teamId, deviceId, keyFingerprint, employeeId, chatId } = proof.event;
  return Object.freeze({ grantId, accountId, teamId, deviceId, keyFingerprint, employeeId, chatId });
}

export async function verifyChatSenderProof(
  event: ChatSenderEvent,
  signature: string,
  expected: ChatSenderVerification,
  now = Date.now()
): Promise<boolean> {
  try {
    const data = chatSenderEventData(event);
    const grant = expected.grant;
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(grant.issuedAt) || !Number.isSafeInteger(grant.expiresAt) ||
      grant.issuedAt > now || grant.expiresAt <= now || grant.revokedAt !== null ||
      event.issuedAt < grant.issuedAt || event.issuedAt >= grant.expiresAt ||
      event.issuedAt < now - maxEventAgeMs || event.issuedAt > now + maxFutureSkewMs ||
      event.grantId !== grant.grantId || event.accountId !== grant.accountId ||
      event.accountId !== expected.currentOwnerAccountId || event.teamId !== grant.teamId || event.teamId !== expected.teamId ||
      event.deviceId !== grant.deviceId || event.keyFingerprint !== grant.keyFingerprint ||
      event.employeeId !== grant.employeeId || event.employeeId !== expected.employeeId ||
      event.chatId !== grant.chatId || event.chatId !== expected.chatId || event.clientMessageId !== expected.clientMessageId ||
      event.contentHash !== await chatSenderContentHash(expected.acceptedMessage)) return false;

    const publicKeyBytes = decodeBase64(expected.enrolledPublicKey);
    if (event.keyFingerprint !== await deviceIdentityFingerprint(expected.enrolledPublicKey)) return false;
    const keyAlgorithm = expected.enrolledKeyAlgorithm;
    if (keyAlgorithm !== 'Ed25519' && keyAlgorithm !== 'RSA-SHA256') return false;
    const algorithm = keyAlgorithm === 'Ed25519' ? { name: 'Ed25519' }
      : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const publicKey = await crypto.subtle.importKey('spki', publicKeyBytes, algorithm, false, ['verify']);
    if (keyAlgorithm === 'RSA-SHA256' && (publicKey.algorithm as RsaKeyAlgorithm).modulusLength < 2048) return false;
    return await crypto.subtle.verify(algorithm, publicKey, decodeBase64(signature), encoder.encode(data));
  } catch {
    return false;
  }
}
