import * as fs from 'fs';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';
import { readSessionConfig } from '../chat/chat-history-service';
import { resolveSessionPath } from '../chat/session-path-resolver';
import type { FileStorageManager } from '../core/file-storage-manager';

export type NotificationSessionScope = {
  deviceId?: string;
  workspaceId?: string;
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

export function resolveNotificationSessionScope(
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string
): NotificationSessionScope {
  const exactAgentPath = path.join(
    PathManager.getUserDataPath(),
    'agents',
    agentId,
    'sessions',
    sessionId
  );
  const sessionPath = fs.existsSync(exactAgentPath)
    ? exactAgentPath
    : resolveSessionPath(storageManager, { sessionId });
  const config = readSessionConfig(sessionPath);
  const configRecord = asRecord(config);
  const linkedTaskRecord = readLinkedTaskRecord(storageManager, readLinkedTaskId(configRecord));
  const workspaceId =
    readNonEmptyString(configRecord?.workspaceId) ??
    readNonEmptyString(linkedTaskRecord?.workspaceId) ??
    readNonEmptyString(asRecord(linkedTaskRecord?.metadata)?.workspaceId) ??
    readNonEmptyString(asRecord(linkedTaskRecord?.taskMetadata)?.workspaceId);
  const requestedByEmail =
    readRequestedByEmail(configRecord) ?? readRequestedByEmail(linkedTaskRecord);
  const explicitRecipients = [
    ...readAllowedNotificationRecipients(linkedTaskRecord),
    ...readAllowedNotificationRecipients(configRecord),
  ];
  const allowedNotificationRecipientEmails = resolveAllowedNotificationRecipientEmails({
    requestedByEmail,
    allowedNotificationRecipientEmails: explicitRecipients,
  });
  const deviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    undefined;
  return {
    ...(deviceId ? { deviceId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(allowedNotificationRecipientEmails.length > 0
      ? { allowedNotificationRecipientEmails }
      : {}),
  };
}
