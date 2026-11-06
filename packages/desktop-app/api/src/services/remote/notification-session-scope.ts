import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import * as fs from 'fs';
import * as path from 'path';
import { createPublicKey } from 'node:crypto';

import { managedRuntimeRegistry as managedDeviceRegistry } from '../core/managed-runtime-data';

import type { Task } from '@aglit-ai/types';
import { getTaskDefinitionEmployeeId } from '../task/task-definition-contract';

import { PathManager } from '../../utils/path-manager';
import { readSessionConfig } from '../chat/chat-history-service';
import { resolveSessionPath } from '../chat/session-path-resolver';
import type { FileStorageManager } from '../core/file-storage-manager';

export type NotificationSessionScope = {
  deviceId?: string;
  allowedNotificationRecipientEmails?: string[];
};

const TASK_DATABASE_FILENAME = 'tasks.json';
const TASK_KEY_PREFIX = 'task:';
const NOTIFICATION_RECIPIENT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

type UnknownRecord = Record<string, unknown>;

const asRecord = (value: unknown): UnknownRecord | null =>
  value && typeof value === 'object' ? (value as UnknownRecord) : null;

const readNonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const normalizeNotificationRecipientEmails = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const unique = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    const normalized = entry.trim().toLowerCase();
    if (!normalized || !NOTIFICATION_RECIPIENT_EMAIL_PATTERN.test(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return Array.from(unique);
};

const resolveAllowedNotificationRecipientEmails = (params: {
  requestedByEmail?: string;
  allowedNotificationRecipientEmails?: unknown;
}): string[] => {
  const requestedByEmail = readNonEmptyString(params.requestedByEmail)?.toLowerCase();
  const explicitRecipients = normalizeNotificationRecipientEmails(
    params.allowedNotificationRecipientEmails
  );
  if (explicitRecipients.length > 0 && !requestedByEmail) {
    return [];
  }
  const recipients = requestedByEmail
    ? [requestedByEmail, ...explicitRecipients]
    : explicitRecipients;
  return Array.from(new Set(recipients));
};

const readRequestedByEmail = (record: UnknownRecord | null): string | undefined => {
  if (!record) {
    return undefined;
  }
  const metadata = asRecord(record.metadata) ?? asRecord(record.taskMetadata);
  return (
    readNonEmptyString(record.requestedByEmail)?.toLowerCase() ??
    readNonEmptyString(metadata?.requestedByEmail)?.toLowerCase()
  );
};

const readAllowedNotificationRecipients = (record: UnknownRecord | null): string[] => {
  if (!record) {
    return [];
  }
  const metadata = asRecord(record.metadata) ?? asRecord(record.taskMetadata);
  return normalizeNotificationRecipientEmails(
    record.allowedNotificationRecipientEmails ?? metadata?.allowedNotificationRecipientEmails
  );
};

const readLinkedTaskId = (record: UnknownRecord | null): string | undefined => {
  if (!record) {
    return undefined;
  }
  const metadata = asRecord(record.metadata) ?? asRecord(record.taskMetadata);
  const taskRecord = asRecord(record.task);
  return (
    readNonEmptyString(record.taskId) ??
    readNonEmptyString(metadata?.taskId) ??
    readNonEmptyString(taskRecord?.taskId) ??
    readNonEmptyString(taskRecord?.id)
  );
};

const readLinkedTaskRecord = (
  storageManager: FileStorageManager,
  taskId: string | undefined
): UnknownRecord | null => {
  if (!taskId) {
    return null;
  }
  const cached = storageManager.peek<UnknownRecord>('tasks', `${TASK_KEY_PREFIX}${taskId}`);
  if (cached) {
    return asRecord(cached);
  }
  // Compatibility for pre-migration installs. The SQLite-backed task service
  // populates the bounded cache above during normal task loading and updates.
  const tasksDatabasePath = storageManager.getFullFilePath([TASK_DATABASE_FILENAME], {
    ensureParent: false,
  });
  if (!fs.existsSync(tasksDatabasePath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(tasksDatabasePath, 'utf8');
    const parsed = JSON.parse(raw) as UnknownRecord;
    return asRecord(parsed[`${TASK_KEY_PREFIX}${taskId}`]);
  } catch {
    return null;
  }
};

const readInheritedTaskParticipants = (
  storageManager: FileStorageManager,
  task: UnknownRecord
): string[] => {
  const participants = new Set<string>();
  const visited = new Set<string>();
  let current: UnknownRecord | null = task;
  for (let depth = 0; current && depth < 32; depth += 1) {
    const id = readNonEmptyString(current.id);
    if (!id || visited.has(id)) return [];
    visited.add(id);
    const sessionId = readNonEmptyString(current.chatSessionId);
    const employeeId = getTaskDefinitionEmployeeId(current as Task);
    const config = sessionId && employeeId
      ? asRecord(readSessionConfig(employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId)))
      : null;
    for (const email of normalizeNotificationRecipientEmails(config?.participantEmails)) participants.add(email);
    const parentId = readNonEmptyString(current.parentTaskId);
    if (!parentId) {
      const requester = readRequestedByEmail(current) ?? readRequestedByEmail(config) ??
        readNonEmptyString(asRecord(config?.remoteAuth)?.userEmail)?.toLowerCase();
      if (requester) participants.add(requester);
      return [...participants];
    }
    // Do not parse a legacy full catalogue repeatedly for each ancestor/event.
    current = asRecord(storageManager.peek<UnknownRecord>('tasks', `${TASK_KEY_PREFIX}${parentId}`));
  }
  return [];
};

export function resolveNotificationSessionScope(
  storageManager: FileStorageManager,
  employeeId: string,
  sessionId: string
): NotificationSessionScope {
  if (!/^[A-Za-z0-9_-]+$/.test(employeeId) || !/^[A-Za-z0-9_-]+$/.test(sessionId)) {
    return { allowedNotificationRecipientEmails: [] };
  }
  const exactAgentPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId);
  const sessionPath = fs.existsSync(exactAgentPath)
    ? exactAgentPath
    : resolveSessionPath(storageManager, { sessionId, employeeId });
  const config = readSessionConfig(sessionPath);
  const configRecord = asRecord(config);
  if (!configRecord || (configRecord.employeeId && configRecord.employeeId !== employeeId)) {
    return { allowedNotificationRecipientEmails: [] };
  }
  const linkedTaskRecord = readLinkedTaskRecord(storageManager, readLinkedTaskId(configRecord));
  const requestedByEmail =
    readRequestedByEmail(linkedTaskRecord) ?? readRequestedByEmail(configRecord) ??
    // Ordinary authenticated chats may not have been converted into tasks yet.
    // Use their saved authenticated user, never an agent/workspace routing ID.
    readNonEmptyString(asRecord(configRecord?.remoteAuth)?.userEmail)?.toLowerCase();
  const explicitRecipients = [
    ...readAllowedNotificationRecipients(linkedTaskRecord),
    ...readAllowedNotificationRecipients(configRecord),
    ...normalizeNotificationRecipientEmails(configRecord?.participantEmails),
  ];
  const allowedNotificationRecipientEmails = linkedTaskRecord?.parentTaskId
    ? readInheritedTaskParticipants(storageManager, linkedTaskRecord)
    : resolveAllowedNotificationRecipientEmails({
        requestedByEmail,
        allowedNotificationRecipientEmails: explicitRecipients,
      });
  const deviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    undefined;
  return {
    ...(deviceId ? { deviceId } : {}),
    ...(linkedTaskRecord?.parentTaskId || allowedNotificationRecipientEmails.length > 0
      ? { allowedNotificationRecipientEmails }
      : {}),
  };
}

/** Resolve legacy local ownership without treating a routing ID as identity. */
export async function resolveLocalAttentionOwner(
  storageManager: FileStorageManager,
  deviceId: string
): Promise<string | undefined> {
  const managedDevice = managedDeviceRegistry.find(device => device.deviceId === deviceId);
  if (managedDevice) {
    // Managed ownership is the canonical registry assignment, bound to the
    // runtime's existing private key. Never generate a key during authorization.
    const remoteAccess = managedDevice.remoteAccess;
    const ownerEmail = remoteAccess && 'ownerEmail' in remoteAccess ? remoteAccess.ownerEmail : undefined;
    const owner = typeof ownerEmail === 'string' ? ownerEmail.trim().toLowerCase() : undefined;
    const registeredKey = managedDevice.deviceIdentity?.publicKey;
    if (!managedDevice.remoteAccess?.enabled || !owner || !registeredKey) return undefined;
    try {
      const privateKey = await fs.promises.readFile(
        storageManager.getFullFilePath(['app-rsa-key.pem'], { ensureParent: false })
      );
      const actual = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
      const expected = createPublicKey(registeredKey).export({ type: 'spki', format: 'der' });
      return actual.equals(expected) ? owner : undefined;
    } catch {
      return undefined;
    }
  }
  const oauth = await storageManager.get<{
    userSessions?: Record<string, { session?: { isActive?: boolean }; user?: { email?: string } }>;
  }>('oauth', 'sessions');
  return Object.values(oauth?.userSessions ?? {})
    .find(session => session.session?.isActive === true)?.user?.email;
}

/** Canonical per-session audience check used by consolidated remote middleware. */
export function canReceiveSessionAttention(
  storageManager: FileStorageManager,
  input: {
    employeeId: string;
    sessionId: string;
    viewerEmail: string;
    localOwnerEmail?: string;
    recipientEmails: readonly string[];
  }
): boolean {
  const viewer = input.viewerEmail.trim().toLowerCase();
  if (!NOTIFICATION_RECIPIENT_EMAIL_PATTERN.test(viewer) ||
      !/^[a-zA-Z0-9_-]+$/.test(input.employeeId) ||
      !/^[a-zA-Z0-9_-]+$/.test(input.sessionId)) return false;
  // Authorization never falls back to a different agent's similarly named session.
  const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), input.employeeId, 'sessions', input.sessionId);
  const config = asRecord(readSessionConfig(sessionPath));
  if (!config || (config.employeeId && config.employeeId !== input.employeeId)) return false;
  const scope = resolveNotificationSessionScope(storageManager, input.employeeId, input.sessionId);

  const publishedRecipients = normalizeNotificationRecipientEmails(input.recipientEmails);
  if (input.recipientEmails.length > 0 && !publishedRecipients.includes(viewer)) return false;
  const currentRecipients = scope.allowedNotificationRecipientEmails ?? [];
  const remoteAuth = asRecord(config.remoteAuth);
  const sessionUser = readNonEmptyString(remoteAuth?.userEmail)?.toLowerCase();
  if (scope.allowedNotificationRecipientEmails !== undefined) return currentRecipients.includes(viewer);
  if (sessionUser) return sessionUser === viewer;
  // Unknown/API-key-only private principals cannot inherit workspace-wide access.
  if (remoteAuth) return false;
  // Legacy local chats have no remote principal. Only the authenticated local
  // owner may receive their attention, never every member of the workspace.
  return !!input.localOwnerEmail && input.localOwnerEmail.trim().toLowerCase() === viewer;
}
