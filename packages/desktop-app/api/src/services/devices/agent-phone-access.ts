import { createHash, randomUUID } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { RegisteredDeviceScope } from './registered-device-service';

const namespace = 'employee-phone-access';
type Preference = { version: 1; enabled: boolean; revision: string };
const key = (scope: RegisteredDeviceScope) => createHash('sha256').update(JSON.stringify([
  scope.workspaceId.replace(/^aglref_/i, ''), scope.agentId, scope.primaryLaptopDeviceId,
])).digest('hex');

/** This preference narrows an already authenticated assignment; it never grants ownership. */
export async function readAgentPhoneAccess(storage: FileStorageManager, scope: RegisteredDeviceScope) {
  const stored = await storage.get<Preference>(namespace, key(scope));
  if (!stored) return null;
  if (stored.version !== 1 || typeof stored.enabled !== 'boolean' ||
      typeof stored.revision !== 'string' || !/^[a-f0-9-]{36}$/.test(stored.revision))
    throw Error('Phone access settings are unavailable');
  return stored.enabled ? stored.revision : null;
}

export async function writeAgentPhoneAccess(storage: FileStorageManager, scope: RegisteredDeviceScope, enabled: boolean) {
  await storage.put<Preference>(namespace, key(scope), { version: 1, enabled, revision: randomUUID() });
}

export async function assertAgentPhoneAccess(storage: FileStorageManager, scope: RegisteredDeviceScope, revision?: string) {
  const current = await readAgentPhoneAccess(storage, scope);
  if (!current || revision !== undefined && revision !== current) throw Error('Phone access is disabled or changed');
  return current;
}

/** Committed cross-process invalidation, scoped to this active video reader. */
export async function watchAgentPhoneAccess(storage: FileStorageManager, scope: RegisteredDeviceScope,
  revision: string, revoked: () => void) {
  let active = true, pending = false, dirty = false;
  const check = async () => {
    dirty = true;
    if (pending || !active) return;
    pending = true;
    try {
      do {
        dirty = false;
        await assertAgentPhoneAccess(storage, scope, revision);
      } while (dirty && active);
    } catch { if (active) { active = false; revoked(); } }
    finally { pending = false; }
  };
  const unsubscribe = await storage.subscribeNamespace(namespace, () => { void check(); });
  try { await assertAgentPhoneAccess(storage, scope, revision); }
  catch (error) { active = false; unsubscribe(); throw error; }
  return () => { active = false; unsubscribe(); };
}
