import { employeeStoragePath } from '../identity/installed-employee-identity';
import * as fs from 'node:fs';
import path from 'node:path';

const safeId = (value: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value);
const readConfig = (directory: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(directory, 'session-config.json'), 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session scope');
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/** Internal part of consolidated authorization, after authentication and before chat handlers.
 * Persisted canonical ownership must match the authenticated agent.
 */
type CanonicalChatScopeInput = {
  userDataPath: string;
  sessionId: string;
  authorizedEmployeeId: string;
  requirePersistedScope?: boolean;
  authorizedDeviceId?: string;
  requiredTaskId?: string;
  requiredPurpose?: 'setup-terminal';
};
type ConfigReader = (filename: string) => Record<string, unknown> | undefined;

export function assertCanonicalChatScope(input: CanonicalChatScopeInput, inspectConfig?: ConfigReader): void {
  const read = (directory: string) => inspectConfig?.(path.join(directory, 'session-config.json')) ?? readConfig(directory);
  assertScope(input, read);
}

function assertScope(input: CanonicalChatScopeInput, read: typeof readConfig): void {
  const { userDataPath, sessionId, authorizedEmployeeId } = input;
  if (!safeId(sessionId) || !safeId(authorizedEmployeeId)) throw new Error('Invalid session scope');
  const canonical = read(path.join(userDataPath, 'sessions', sessionId));
  if (canonical?.nativeHistorySourceSessionId !== undefined) {
    const sourceId = text(canonical.nativeHistorySourceSessionId);
    if (!safeId(sourceId) || sourceId === sessionId) throw new Error('Invalid native source scope');
    const sourceCanonicalDirectory = path.join(userDataPath, 'sessions', sourceId);
    const sourceOwnedDirectory = employeeStoragePath(userDataPath, authorizedEmployeeId, 'sessions', sourceId);
    const sourceCanonical = read(sourceCanonicalDirectory);
    const sourceOwned = read(sourceOwnedDirectory);
    if (sourceCanonical?.nativeHistorySourceSessionId || sourceOwned?.nativeHistorySourceSessionId)
      throw new Error('Chained native source scope denied');
    assertScope({ ...input, sessionId: sourceId, requirePersistedScope: true }, directory =>
      directory === sourceCanonicalDirectory ? sourceCanonical : directory === sourceOwnedDirectory ? sourceOwned : read(directory));
  }
  const canonicalOwner = text(canonical?.employeeId);
  const owner = canonicalOwner || authorizedEmployeeId;
  if (!safeId(owner)) throw new Error('Invalid canonical session owner');
  const owned = read(employeeStoragePath(userDataPath, owner, 'sessions', sessionId));
  if (input.requirePersistedScope && !canonical && !owned) {
    throw new Error('Persisted session scope is unavailable');
  }
  if (input.requirePersistedScope && !canonicalOwner && text(owned?.employeeId) !== authorizedEmployeeId) {
    throw new Error('Persisted session owner is unavailable');
  }
  if (input.authorizedDeviceId) {
    const devices = [text(canonical?.deviceId), text(owned?.deviceId)].filter(Boolean);
    if (!devices.length || devices.some(deviceId => deviceId !== input.authorizedDeviceId)) {
      throw new Error('Canonical session runtime access denied');
    }
  }
  if (input.requiredTaskId) {
    const tasks = [text(canonical?.taskId), text(owned?.taskId)].filter(Boolean);
    if (!safeId(input.requiredTaskId) || !tasks.length || tasks.some(taskId => taskId !== input.requiredTaskId)) {
      throw new Error('Canonical session task access denied');
    }
  }
  if (input.requiredPurpose && (!owned || owned.purpose !== input.requiredPurpose || (canonical && canonical.purpose !== input.requiredPurpose))) throw new Error('Canonical chat purpose access denied');
  if (owner !== authorizedEmployeeId) throw new Error('Canonical owner access denied');
  if (text(owned?.employeeId) && text(owned?.employeeId) !== owner) throw new Error('Conflicting session owner');
}
