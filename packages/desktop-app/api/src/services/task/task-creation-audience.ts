import { container } from 'tsyringe';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';

export type TaskCreationAudience = { requesterEmail?: string; participantEmails: string[] };
const email = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

/** Attribution from an authenticated enrolled peer, never an authorization grant. */
export function parseTaskCreationAudience(value: unknown): TaskCreationAudience | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => key !== 'requesterEmail' && key !== 'participantEmails'))
    throw Error('Invalid delegated task creator audience');
  const source = value as Record<string, unknown>;
  if (source.requesterEmail !== undefined && !email(source.requesterEmail) ||
      !Array.isArray(source.participantEmails) || source.participantEmails.length > 64 ||
      !source.participantEmails.every(email))
    throw Error('Invalid delegated task creator audience');
  const requesterEmail = typeof source.requesterEmail === 'string'
    ? source.requesterEmail.trim().toLowerCase() : undefined;
  return {
    ...(requesterEmail ? { requesterEmail } : {}),
    participantEmails: [...new Set([
      ...(requesterEmail ? [requesterEmail] : []),
      ...source.participantEmails.map(value => value.trim().toLowerCase()),
    ])],
  };
}

/** Resolve the originating chat before crossing devices; never infer its user from the device owner. */
export async function readTaskCreationAudience(
  storage: FileStorageManager, context: ToolExecutionContext
): Promise<TaskCreationAudience> {
  const { employeeId, sessionId } = context;
  if (!employeeId || !sessionId || !/^[a-zA-Z0-9_-]+$/.test(employeeId) || !/^[a-zA-Z0-9_-]+$/.test(sessionId))
    throw Error('Original task creator session required');
  const [{ readSessionConfig }, { TaskService }] = await Promise.all([
    import('../chat/chat-history-service'), import('./task-service'),
  ]);
  const config = readSessionConfig(employeeStoragePath(storage.userDataPath, employeeId, 'sessions', sessionId));
  if (!config) throw Error('Original task creator session unavailable');
  const tasks = container.resolve(TaskService);
  const task = await tasks.resolveTaskBySessionId(sessionId);
  if (task) return parseTaskCreationAudience(await tasks.resolveTaskAudience(task))!;
  const requesterEmail = config.requestedByEmail ?? config.remoteAuth?.userEmail;
  return parseTaskCreationAudience({
    ...(requesterEmail ? { requesterEmail } : {}),
    participantEmails: config.participantEmails ?? [],
  })!;
}
