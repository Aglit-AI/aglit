import { employeeStoragePath, readInstalledEmployeeIdentity, assertInstalledEmployeeOwner } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import * as fs from 'fs';
import * as path from 'path';
import { getLocalSessionDeviceId, readStoredSquadCreationScope, type StoredSquadCreationScope } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { loadCurrentSquadRoster } from './squad-roster-client';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { currentModelOwner } from '../provider/user-model-connections';

import type { Task } from '@aglit-ai/types';
import { getTaskDefinitionEmployeeId } from '../task/task-definition-contract';

import { PathManager } from '../../utils/path-manager';
import { readSessionConfig } from '../chat/chat-history-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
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

let legacyTaskCatalogue: { path: string; exists: boolean; checkedAt: number } | undefined;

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
  // The legacy catalogue only exists before migration; it is never recreated. Check for
  // it once a minute instead of on every task-cache miss.
  const now = Date.now();
  if (legacyTaskCatalogue?.path !== tasksDatabasePath || now - legacyTaskCatalogue.checkedAt > 60_000) {
    legacyTaskCatalogue = { path: tasksDatabasePath, exists: fs.existsSync(tasksDatabasePath), checkedAt: now };
  }
  if (!legacyTaskCatalogue.exists) {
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
  task: UnknownRecord,
  collect?: (sessionId: string, config: UnknownRecord) => void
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
    if (sessionId && config?.squadCreationScope) collect?.(sessionId, config);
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
  sessionId: string,
  collect?: (sessionId: string, config: UnknownRecord) => void
): NotificationSessionScope {
  if (!/^[A-Za-z0-9_-]+$/.test(employeeId) || !/^[A-Za-z0-9_-]+$/.test(sessionId)) {
    return { allowedNotificationRecipientEmails: [] };
  }
  const exactAgentPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId);
  // The exact agent-owned config is served from the session-config read model; only
  // a chat without one falls back to the legacy path resolver.
  const config = readSessionConfig(exactAgentPath) ??
    readSessionConfig(resolveSessionPath(storageManager, { sessionId, employeeId, ensureDirectory: false }));
  const configRecord = asRecord(config);
  if (!configRecord || (configRecord.employeeId && configRecord.employeeId !== employeeId)) {
    return { allowedNotificationRecipientEmails: [] };
  }
  if (configRecord.squadCreationScope) collect?.(sessionId, configRecord);
  const linkedTaskRecord = readLinkedTaskRecord(storageManager, readLinkedTaskId(configRecord));
  const requestedByEmail =
    readRequestedByEmail(linkedTaskRecord) ?? readRequestedByEmail(configRecord) ??
    // Ordinary authenticated chats may not have been converted into tasks yet.
    // Use their saved authenticated user, never an agent/workspace routing ID.
    readNonEmptyString(asRecord(configRecord?.remoteAuth)?.userEmail)?.toLowerCase();
  const explicitRecipients = [
    ...readAllowedNotificationRecipients(linkedTaskRecord),
    ...readAllowedNotificationRecipients(configRecord),
  ];
  const participants = normalizeNotificationRecipientEmails(configRecord.participantEmails);
  const allowedNotificationRecipientEmails = linkedTaskRecord?.parentTaskId
    ? readInheritedTaskParticipants(storageManager, linkedTaskRecord, collect)
    : Array.from(new Set([
        ...resolveAllowedNotificationRecipientEmails({
          requestedByEmail,
          allowedNotificationRecipientEmails: explicitRecipients,
        }),
        // Canonical membership is sufficient even for local/desktop chats with
        // no remote requester. Notification allowlists retain requester binding.
        ...participants,
      ]));
  const deviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    readInstalledEmployeeIdentity(storageManager.userDataPath)?.deviceId ||
    undefined;
  return {
    ...(deviceId ? { deviceId } : {}),
    ...(linkedTaskRecord?.parentTaskId || allowedNotificationRecipientEmails.length > 0
      ? { allowedNotificationRecipientEmails }
      : {}),
  };
}

/** Derive live subscriptions separately. Never copy the result into session
 * config or a delegated task, where it would survive a membership change. */
export async function resolveCurrentNotificationSessionScope(
  storageManager: FileStorageManager, employeeId: string, sessionId: string, viewer?: string,
  onSquad?: (scope: StoredSquadCreationScope, emails: string[]) => void
): Promise<NotificationSessionScope> {
  const sources = new Map<string, UnknownRecord>();
  const scope = resolveNotificationSessionScope(storageManager, employeeId, sessionId,
    (id, config) => sources.set(id, config));
  const recipients = scope.allowedNotificationRecipientEmails;
  if (!sources.size || !recipients?.length || (viewer && recipients.includes(viewer))) return scope;
  const rosters = await Promise.all([...sources].map(async ([id, sessionConfig]) => {
    const roster = await loadCurrentSquadRoster({ sessionConfig, sessionId: id, userDataPath: storageManager.userDataPath });
    if (onSquad && id === sessionId) {
      const proof = readStoredSquadCreationScope(sessionConfig, id);
      // A signed starter still needs proof when the squad is empty. The relay
      // independently verifies the signature and current membership for each batch.
      if (proof) onSquad(proof, roster ?? []);
    }
    return roster;
  }));
  return { ...scope, allowedNotificationRecipientEmails: [...new Set([
    ...recipients, ...rosters.flatMap(emails => emails ?? []),
  ])] };
}

/** Notifications belong to the current signed-in account on this original installation.
 * Package rosters and retained deployment data never identify a notification recipient. */
export async function resolveLocalAttentionOwner(
  storageManager: FileStorageManager,
  deviceId: string
): Promise<string | undefined> {
  try {
    if (getLocalSessionDeviceId() !== deviceId) return undefined;
    const installed = readInstalledEmployeeIdentity(storageManager.userDataPath);
    const identity = await readRemoteDeviceIdentity(storageManager.userDataPath);
    if (installed) assertInstalledEmployeeOwner(installed, deviceId, identity.fingerprint);
    const owner = await currentModelOwner(storageManager);
    if (getLocalSessionDeviceId() !== deviceId ||
        JSON.stringify(readInstalledEmployeeIdentity(storageManager.userDataPath)) !== JSON.stringify(installed))
      return undefined;
    return owner.email;
  } catch {
    return undefined;
  }
}


/** Canonical per-session audience check used by consolidated remote middleware. */
export async function canReceiveSessionAttention(
  storageManager: FileStorageManager,
  input: {
    employeeId: string;
    sessionId: string;
    viewerEmail: string;
    localOwnerEmail?: string;
    recipientEmails: readonly string[];
  }
): Promise<boolean> {
  const viewer = input.viewerEmail.trim().toLowerCase();
  if (!NOTIFICATION_RECIPIENT_EMAIL_PATTERN.test(viewer) ||
      !/^[a-zA-Z0-9_-]+$/.test(input.employeeId) ||
      !/^[a-zA-Z0-9_-]+$/.test(input.sessionId)) return false;
  // Authorization never falls back to a different agent's similarly named session.
  const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), input.employeeId, 'sessions', input.sessionId);
  const config = asRecord(readSessionConfig(sessionPath));
  if (!config || (config.employeeId && config.employeeId !== input.employeeId)) return false;
  const publishedRecipients = normalizeNotificationRecipientEmails(input.recipientEmails);
  if (input.recipientEmails.length > 0 && !publishedRecipients.includes(viewer)) return false;
  const scope = await resolveCurrentNotificationSessionScope(storageManager, input.employeeId, input.sessionId, viewer);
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
