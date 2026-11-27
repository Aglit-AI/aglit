import { createHash, randomUUID, sign } from 'node:crypto';
import { link, mkdir, open, readdir, readFile, unlink } from 'node:fs/promises';
import * as path from 'node:path';
import {
  parseSignedChatSenderEvent,
  signChatSenderEvent,
  verifyRegisteredChatSender,
  type ChatSenderBinding,
  type ChatSenderGrant,
  type ChatSenderRegistration,
  type SignedChatSenderEvent,
} from '@aglit-ai/crypto/chat-sender-proof';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';

type GrantTarget = Readonly<{ teamId: string; employeeId: string; chatId: string }>;
type OwnerScope = Readonly<{
  accountId: string;
  assertCurrent(target: GrantTarget): Promise<void>;
}>;
type CurrentIdentityResolver = (target: GrantTarget, enrolledDeviceId: string) => Promise<{
  accountId: string;
  registration: ChatSenderRegistration;
} | null>;

const maxLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const grantIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function matchesTarget(grant: ChatSenderGrant, target: GrantTarget): boolean {
  return grant.teamId === target.teamId && grant.employeeId === target.employeeId && grant.chatId === target.chatId;
}

function isFsError(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

async function readOptional<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (error) {
    if (isFsError(error, 'ENOENT')) return null;
    throw error;
  }
}

async function createRecord(file: string, record: object): Promise<boolean> {
  const directory = path.dirname(file);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(record));
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, file);
      return true;
    } catch (error) {
      if (isFsError(error, 'EEXIST')) return false;
      throw error;
    }
  } finally {
    await unlink(temporary);
  }
}

export class ChatSenderGrantStore {
  private readonly profile: string;
  private readonly directory: string;

  constructor(profile: string) {
    this.profile = profile;
    this.directory = path.join(profile, 'security', 'chat-sender-grants');
  }

  async issue(input: {
    owner: OwnerScope;
    target: GrantTarget;
    registration: ChatSenderRegistration;
    expiresAt: number;
  }): Promise<ChatSenderGrant> {
    const { owner, target, registration, expiresAt } = input;
    await owner.assertCurrent(target);
    const issuedAt = Date.now();
    if (!owner.accountId || owner.accountId !== registration.accountId ||
      target.teamId !== registration.teamId || registration.revokedAt !== null ||
      !registration.deviceId || !registration.publicKey || !target.teamId || !target.employeeId || !target.chatId ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt || expiresAt > issuedAt + maxLifetimeMs) {
      throw new Error('Current owner and matching enrollment required for chat sender grant');
    }
    const grant: ChatSenderGrant = Object.freeze({
      grantId: randomUUID(), accountId: owner.accountId, teamId: target.teamId,
      deviceId: registration.deviceId, employeeId: target.employeeId, chatId: target.chatId,
      keyFingerprint: createHash('sha256').update(Buffer.from(registration.publicKey, 'base64')).digest('hex'),
      issuedAt, expiresAt, revokedAt: null,
    });
    if (!await createRecord(path.join(this.directory, `${grant.grantId}.json`), grant)) {
      throw new Error('Chat sender grant identifier already exists');
    }
    return grant;
  }

  async read(grantId: string): Promise<ChatSenderGrant | null> {
    if (!grantIdPattern.test(grantId)) return null;
    const grant = await readOptional<ChatSenderGrant>(path.join(this.directory, `${grantId}.json`));
    if (!grant || grant.grantId !== grantId) return null;
    const revocation = await readOptional<{ revokedAt: number }>(path.join(this.directory, `${grantId}.revoked.json`));
    if (revocation && !Number.isSafeInteger(revocation.revokedAt)) throw new Error('Invalid chat sender grant revocation');
    return Object.freeze({ ...grant, revokedAt: revocation?.revokedAt ?? grant.revokedAt });
  }

  async revoke(grantId: string, owner: OwnerScope): Promise<boolean> {
    const grant = await this.read(grantId);
    if (!grant || grant.accountId !== owner.accountId) return false;
    await owner.assertCurrent(grant);
    if (grant.revokedAt !== null) return true;
    await createRecord(path.join(this.directory, `${grantId}.revoked.json`), { revokedAt: Date.now() });
    return true;
  }

  async listForOwner(owner: OwnerScope, target: GrantTarget): Promise<ChatSenderGrant[]> {
    await owner.assertCurrent(target);
    let files: string[];
    try {
      files = await readdir(this.directory);
    } catch (error) {
      if (isFsError(error, 'ENOENT')) return [];
      throw error;
    }
    const grants: ChatSenderGrant[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const grant = await this.read(file.slice(0, -'.json'.length));
      if (grant && grant.accountId === owner.accountId && matchesTarget(grant, target)) grants.push(grant);
    }
    await owner.assertCurrent(target);
    return grants.sort((left, right) => right.issuedAt - left.issuedAt || left.grantId.localeCompare(right.grantId));
  }

  async verify(input: {
    proof: unknown;
    target: GrantTarget;
    clientMessageId: string;
    acceptedMessage: string;
    resolveCurrentIdentity: CurrentIdentityResolver;
  }): Promise<ChatSenderBinding | null> {
    const proof = parseSignedChatSenderEvent(input.proof);
    if (!proof) return null;
    const grant = await this.read(proof.event.grantId);
    const { target } = input;
    if (!grant || grant.revokedAt !== null || !matchesTarget(grant, target)) return null;
    const identity = await input.resolveCurrentIdentity(target, grant.deviceId);
    if (!identity) return null;
    const verified = await verifyRegisteredChatSender(proof, {
      grant,
      registration: identity.registration,
      currentOwnerAccountId: identity.accountId,
      ...target,
      clientMessageId: input.clientMessageId,
      acceptedMessage: input.acceptedMessage,
    });
    if (!verified) return null;
    const current = await this.read(grant.grantId);
    return current && current.revokedAt === null && current.expiresAt > Date.now() ? verified : null;
  }

  async signForEnrolledDesktop(input: {
    grantId: string;
    target: GrantTarget;
    localDeviceId: string;
    clientMessageId: string;
    acceptedMessage: string;
    readSignedInSession: () => Promise<Readonly<{ accountId: string; sessionId: string }> | null>;
    resolveCurrentIdentity: CurrentIdentityResolver;
  }): Promise<SignedChatSenderEvent | null> {
    const { target, localDeviceId, clientMessageId, acceptedMessage, readSignedInSession, resolveCurrentIdentity } = input;
    const grant = await this.read(input.grantId);
    if (!grant || !matchesTarget(grant, target) || grant.deviceId !== localDeviceId ||
      grant.revokedAt !== null || grant.expiresAt <= Date.now()) return null;
    const signedIn = await readSignedInSession();
    if (!signedIn?.sessionId || signedIn.accountId !== grant.accountId) return null;
    const current = await resolveCurrentIdentity(target, localDeviceId);
    const registration = current?.registration;
    if (!current || !registration || current.accountId !== grant.accountId ||
      registration.accountId !== grant.accountId || registration.teamId !== grant.teamId ||
      registration.deviceId !== localDeviceId || registration.revokedAt !== null ||
      registration.keyAlgorithm !== 'RSA-SHA256') return null;

    const identity = await readRemoteDeviceIdentity(this.profile);
    if (identity.publicKey !== registration.publicKey || identity.fingerprint !== grant.keyFingerprint) return null;
    const { grantId, accountId, teamId, deviceId, keyFingerprint, employeeId, chatId } = grant;
    const proof = await signChatSenderEvent({ grantId, accountId, teamId, deviceId, keyFingerprint, employeeId, chatId },
      clientMessageId, acceptedMessage, async canonicalEvent =>
        sign('RSA-SHA256', Buffer.from(canonicalEvent), identity.key).toString('base64'));
    if (!await this.verify({ proof, target, clientMessageId, acceptedMessage, resolveCurrentIdentity })) return null;
    const currentSession = await readSignedInSession();
    return currentSession?.accountId === signedIn.accountId && currentSession.sessionId === signedIn.sessionId ? proof : null;
  }
}
