import type { FileStorageManager } from '../core/file-storage-manager';

export type LocalGuestSetupInput = {
  executionTarget: 'vm' | 'host';
  vmId?: string;
  employeeName: string;
  ownerEmail?: string;
  invitedEmails?: string[];
  provider: string;
  model: string;
  systemPrompt: string;
  skillIds?: string[];
  requestedSharedFolders?: string[];
};

export type LocalGuestSetup = Omit<LocalGuestSetupInput, 'ownerEmail'> & {
  ownerEmail: string;
  invitedEmails: string[];
  skillIds: string[];
  requestedSharedFolders: string[];
  remotePublishingEnabled: false;
};

type StoredSetup = { ownerUserId: string; setup: LocalGuestSetup };
const database = 'local-guest-setup';
const key = 'configuration';
let pendingWrite: Promise<unknown> = Promise.resolve();

export class LocalGuestSetupError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 403
  ) {
    super(message);
  }
}

export const requireLocalGuestPrincipal = (
  userId: string | undefined,
  userEmail: string | undefined
): { userId: string; userEmail: string } => {
  if (!userId || !userEmail) throw new LocalGuestSetupError('Authentication required', 401);
  return { userId, userEmail };
};

const text = (value: unknown, name: string, max: number, empty = false): string => {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) {
    throw new LocalGuestSetupError(`Invalid ${name}`, 400);
  }
  return value.trim();
};

const email = (value: unknown): string => {
  const normalized = text(value, 'email', 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new LocalGuestSetupError('Invalid email', 400);
  }
  return normalized;
};

const strings = (value: unknown, name: string, count: number, max: number): string[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > count)
    throw new LocalGuestSetupError(`Invalid ${name}`, 400);
  return Array.from(new Set(value.map(item => text(item, name, max))));
};

export const parseLocalGuestSetup = (
  input: unknown,
  authenticatedEmail: string
): LocalGuestSetup => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new LocalGuestSetupError('Invalid setup request', 400);
  }
  const value = input as Record<string, unknown>;
  const allowed = [
    'executionTarget',
    'vmId',
    'employeeName',
    'ownerEmail',
    'invitedEmails',
    'provider',
    'model',
    'systemPrompt',
    'skillIds',
    'requestedSharedFolders',
  ];
  if (Object.keys(value).some(field => !allowed.includes(field))) {
    throw new LocalGuestSetupError('Unsupported setup field', 400);
  }
  const ownerEmail = email(authenticatedEmail);
  if (value.ownerEmail !== undefined && email(value.ownerEmail) !== ownerEmail) {
    throw new LocalGuestSetupError('Owner email does not match authenticated user', 403);
  }
  if (value.executionTarget !== 'vm' && value.executionTarget !== 'host') {
    throw new LocalGuestSetupError('Invalid execution target', 400);
  }
  const vmId = value.vmId === undefined ? undefined : text(value.vmId, 'VM name', 64);
  if (vmId && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(vmId)) {
    throw new LocalGuestSetupError('Invalid VM name', 400);
  }
  if (value.executionTarget === 'host' && vmId !== undefined) {
    throw new LocalGuestSetupError('On-device setup cannot select a VM', 400);
  }
  const invitedEmails = strings(value.invitedEmails, 'invited emails', 20, 254).map(email);
  return {
    executionTarget: value.executionTarget,
    ...(vmId ? { vmId } : {}),
    employeeName: text(value.employeeName, 'employee name', 100),
    ownerEmail,
    invitedEmails: invitedEmails.filter(invited => invited !== ownerEmail),
    provider: text(value.provider, 'provider', 100),
    model: text(value.model, 'model', 100),
    systemPrompt: text(value.systemPrompt, 'system prompt', 16000, true),
    skillIds: strings(value.skillIds, 'skill IDs', 50, 128),
    requestedSharedFolders: strings(value.requestedSharedFolders, 'requested folders', 20, 1024),
    remotePublishingEnabled: false,
  };
};

export const readLocalGuestSetup = async (
  storage: FileStorageManager,
  ownerUserId: string
): Promise<LocalGuestSetup | null> => {
  const stored = await storage.get<StoredSetup>(database, key);
  if (!stored) return null;
  if (stored.ownerUserId !== ownerUserId)
    throw new LocalGuestSetupError('Setup belongs to another user', 403);
  return stored.setup;
};

export const saveLocalGuestSetup = async (
  storage: FileStorageManager,
  ownerUserId: string,
  ownerEmail: string,
  input: unknown
): Promise<LocalGuestSetup> => {
  const setup = parseLocalGuestSetup(input, ownerEmail);
  const save = async (): Promise<LocalGuestSetup> => {
    await readLocalGuestSetup(storage, ownerUserId);
    await storage.put<StoredSetup>(database, key, { ownerUserId, setup });
    return setup;
  };
  const result = pendingWrite.then(save, save);
  pendingWrite = result.catch(() => {});
  return result;
};
