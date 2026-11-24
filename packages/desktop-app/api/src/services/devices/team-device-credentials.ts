import { execFile } from 'node:child_process';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { closeSync, constants, fstatSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { PathManager } from '../../utils/path-manager';
import { readPrivateCredentialFile, writePrivateCredentialFile } from './private-credential-file';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { currentModelOwner } from '../provider/user-model-connections';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { executePrivateEmployeeTool, privateEmployeeRoster } from './private-employee-tools';

const run = promisify(execFile);
const database = 'security/team-device-credentials';
export const deviceCredentialServices = ['system', 'phone-passcode', 'windows-pin', 'chrome-remote-desktop'] as const;
export type DeviceCredentialService = typeof deviceCredentialServices[number];
type Grant = { ownerId: string; teamId: string; deviceId: string; service: string;
  username?: string; keychainItem?: string; keychainAccount?: string; description?: string };
export type SharedDeviceCredential = { password: string; source: string };
type WriteMode = 'create' | 'update';
// Serialize check-and-write operations for a single local credential. Never hold
// this lock while waiting for another employee or a caller's approval.
const writes = new Map<string, Promise<void>>();
async function withCredentialWrite<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = writes.get(key) ?? Promise.resolve();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const tail = previous.then(() => pending);
  writes.set(key, tail);
  await previous;
  try { return await operation(); }
  finally { release(); if (writes.get(key) === tail) writes.delete(key); }
}

export function isDeviceCredentialService(value: unknown): value is DeviceCredentialService {
  return deviceCredentialServices.includes(value as DeviceCredentialService);
}
const grantKey = (ownerId: string, teamId: string, service: string, username?: string) =>
  createHash('sha256').update(JSON.stringify(username === undefined
    ? [ownerId, teamId, service] : [ownerId, teamId, service, username.toLowerCase()])).digest('hex');
const credentialPath = (ownerId: string, teamId: string, service: string, username?: string) =>
  path.join(PathManager.getUserDataPath(), 'credentials', 'shared-device-defaults',
    grantKey(ownerId, teamId, service, username) + '.json');
type SavedCredential = { version: 1; ownerId: string; teamId: string; deviceId: string;
  service: string; username?: string; password: string };

async function scope(storage: FileStorageManager, context: ToolExecutionContext, ownerRead = false) {
  if (!context.employeeId || (!context.sessionId && !ownerRead)) throw Error('Original employee session required');
  context.abortSignal?.throwIfAborted();
  const owner = await currentModelOwner(storage), deviceId = getLocalSessionDeviceId();
  // Private peer reads carry the authenticated owner principal rather than a local chat.
  if (!context.sessionId && context.userId !== owner.ownerId)
    throw Error('Authenticated credential owner required');
  const team = await currentEnrollmentTeam(storage, deviceId, true);
  if (!team?.computers.some(peer => peer.deviceId === deviceId)) throw Error('Current enrolled team required');
  // Trust is the set of device keys; order and presence fields (names, last
  // seen) may differ between reads of the same team.
  const roster = (computers: { deviceId: string; publicKey: string }[]) =>
    JSON.stringify(computers.map(peer => [peer.deviceId, peer.publicKey]).sort(([a], [b]) => a.localeCompare(b)));
  const trusted = roster(team.computers);
  const assertCurrent = async () => {
    context.abortSignal?.throwIfAborted();
    const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId)
      throw Error('Credential owner sign-in changed');
    if (getLocalSessionDeviceId() !== deviceId) throw Error('Credential device identity changed');
    const latest = await currentEnrollmentTeam(storage, deviceId, true);
    if (!latest || latest.teamId !== team.teamId) throw Error('Credential team changed');
    if (roster(latest.computers) !== trusted) throw Error('Credential team computers changed');
  };
  return { owner, deviceId, team, assertCurrent };
}

/** Explicit import only. Normal retrieval never launches security or prompts. */
async function readKeychain(item: string, account: string, signal?: AbortSignal): Promise<string> {
  if (process.platform !== 'darwin') throw Error('Keychain sharing requires its original Mac');
  try {
    const { stdout } = await run('/usr/bin/security',
      ['find-generic-password', '-s', item, '-a', account, '-w'],
      { encoding: 'utf8', maxBuffer: 16384, timeout: 20000, signal });
    const password = stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout;
    if (!password || password.length > 8192) throw Error('Invalid credential');
    return password;
  } catch {
    // execFile errors contain captured stdout/stderr. Never propagate them.
    throw Error('Shared Keychain credential is unavailable; inspect its native access prompt');
  }
}

export async function shareKeychainDeviceCredential(storage: FileStorageManager, context: ToolExecutionContext,
  service: string, keychainItem: string, keychainAccount: string, mode?: WriteMode) {
  const current = await scope(storage, context);
  const password = await readKeychain(keychainItem, keychainAccount, context.abortSignal);
  await current.assertCurrent();
  const username = isDeviceCredentialService(service) ? undefined : keychainAccount;
  const grant: Grant = { ownerId: current.owner.ownerId, teamId: current.team.teamId,
    deviceId: current.deviceId, service, username, keychainItem, keychainAccount };
  return saveCredential(storage, current, grant, password, mode);
}

/** Called only with a credential read from the original private account file. */
export async function shareFileCredential(storage: FileStorageManager, context: ToolExecutionContext,
  service: string, username: string, password: string, mode?: WriteMode) {
  const current = await scope(storage, context);
  if (!service || !username || !password || password.length > 8192)
    throw Error('Configured local credential required');
  const account = isDeviceCredentialService(service) ? undefined : username;
  const grant: Grant = { ownerId: current.owner.ownerId, teamId: current.team.teamId,
    deviceId: current.deviceId, service, username: account };
  return saveCredential(storage, current, grant, password, mode);
}

/** Bind an existing owner-authorized shared PIN to the original Mac only after
 * the installed Chrome Remote Desktop host confirms the same value. */
export async function shareVerifiedRemoteDesktopPin(storage: FileStorageManager, context: ToolExecutionContext,
  sourceAccount: string, targetDeviceId: string) {
  const current = await scope(storage, context);
  if (process.platform !== 'darwin' || targetDeviceId !== current.deviceId || sourceAccount === targetDeviceId)
    throw Error('Verify the shared PIN on its original Mac');
  const service = 'remotedesktop.google.com';
  const source = await readLocalSharedDeviceCredential(storage, context, service, current.team.teamId, sourceAccount);
  if (!source || !/^[0-9]{6,64}$/.test(source.password)) throw Error('Saved Remote Desktop PIN unavailable');

  const fd = openSync('/Library/PrivilegedHelperTools/org.chromium.chromoting.json', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let host: { host_id?: unknown; host_secret_hash?: unknown };
  try {
    const config = fstatSync(fd);
    if (!config.isFile() || config.uid !== 0 || config.nlink !== 1 || config.size > 64 * 1024)
      throw Error('Installed Remote Desktop host configuration unavailable');
    host = JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
  if (typeof host.host_id !== 'string' || !host.host_id || host.host_id.length > 256 ||
      typeof host.host_secret_hash !== 'string' || !/^hmac:[A-Za-z0-9+/]{43}=$/.test(host.host_secret_hash))
    throw Error('Installed Remote Desktop verifier unavailable');
  const expected = Buffer.from(host.host_secret_hash.slice(5), 'base64');
  const actual = createHmac('sha256', host.host_id).update(source.password).digest();
  if (!timingSafeEqual(actual, expected)) throw Error('Saved PIN does not match this Remote Desktop host');
  return saveCredential(storage, current, {
    ownerId: current.owner.ownerId, teamId: current.team.teamId, deviceId: current.deviceId,
    service, username: current.deviceId,
  }, source.password, 'create');
}

async function saveCredential(storage: FileStorageManager, current: Awaited<ReturnType<typeof scope>>,
  grant: Grant, password: string, mode?: WriteMode, assertOwner?: () => Promise<void>) {
  const key = grantKey(grant.ownerId, grant.teamId, grant.service, grant.username);
  return withCredentialWrite(database, () => withCredentialWrite(key, async () => {
    await current.assertCurrent();
    const existing = await storage.get<Grant>(database, key);
    if (existing && (existing.ownerId !== grant.ownerId || existing.teamId !== grant.teamId ||
        existing.deviceId !== grant.deviceId || existing.service !== grant.service ||
        existing.username?.toLowerCase() !== grant.username?.toLowerCase()))
      throw Error('Credential sharing grant changed');
    if (mode === 'create' && existing) throw Error('Credential already exists; use update');
    if (mode === 'update' && !existing) throw Error('Credential does not exist; use create');
    if (!existing && (await storage.list(database)).length >= 128) throw Error('Shared credential limit reached');
    await current.assertCurrent();
    await assertOwner?.();
    writePrivateCredentialFile(credentialPath(grant.ownerId, grant.teamId, grant.service, grant.username),
      { version: 1, ...grant, password } satisfies SavedCredential);
    await current.assertCurrent();
    await storage.put(database, key, grant);
    await current.assertCurrent();
    return { team_id: grant.teamId, source_device_id: grant.deviceId, requires_source_online: true };
  }));
}

/** Protected Settings input uses the same owner/device/team grant as imported credentials. */
export async function createSharedPassword(storage: FileStorageManager, context: ToolExecutionContext,
  service: string, username: string, expectedTeamId: string, password: string, assertOwner: () => Promise<void>, description?: string) {
  const current = await scope(storage, context, true);
  if (current.team.teamId !== expectedTeamId) throw Error('Shared password scope changed');
  return saveCredential(storage, current, {
    ownerId: current.owner.ownerId, teamId: current.team.teamId, deviceId: current.deviceId,
    service, username: isDeviceCredentialService(service) ? undefined : username, description,
  }, password, 'create', assertOwner);
}

const fileDatabase = 'security/team-credential-files';
export const maxSharedCredentialFileBytes = 64 * 1024;
type FileGrant = { ownerId: string; teamId: string; deviceId: string; name: string; size: number };
type SavedFile = FileGrant & { version: 1; content: string };
const fileKey = (file: FileGrant) =>
  createHash('sha256').update(JSON.stringify([file.ownerId, file.teamId, file.deviceId, file.name])).digest('hex');
const filePath = (id: string) =>
  path.join(PathManager.getUserDataPath(), 'credentials', 'shared-credential-files', id + '.json');

function ownsSharedFile(current: Awaited<ReturnType<typeof scope>>, grant: FileGrant, id: string) {
  return grant.ownerId === current.owner.ownerId && grant.teamId === current.team.teamId &&
    grant.deviceId === current.deviceId && id === fileKey(grant);
}

export async function listSharedCredentialFiles(storage: FileStorageManager, context: ToolExecutionContext,
  expectedTeamId: string) {
  const current = await scope(storage, context, true);
  if (current.team.teamId !== expectedTeamId) throw Error('Shared file scope changed');
  const keys = await storage.list(fileDatabase);
  if (keys.length > 128) throw Error('Bounded shared file listing required');
  const files: { id: string; name: string; size: number }[] = [];
  for (const id of keys) {
    const grant = await storage.get<FileGrant>(fileDatabase, id);
    if (grant && ownsSharedFile(current, grant, id)) files.push({ id, name: grant.name, size: grant.size });
  }
  await current.assertCurrent();
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

export async function createSharedCredentialFile(storage: FileStorageManager, context: ToolExecutionContext,
  expectedTeamId: string, name: string, content: string, assertOwner: () => Promise<void>) {
  const current = await scope(storage, context, true);
  if (current.team.teamId !== expectedTeamId) throw Error('Shared file scope changed');
  const bytes = Buffer.from(content, 'base64');
  const size = bytes.length;
  const valid = size > 0 && size <= maxSharedCredentialFileBytes && bytes.toString('base64') === content;
  bytes.fill(0);
  if (!valid) throw Error('Invalid shared file');
  const grant = { ownerId: current.owner.ownerId, teamId: current.team.teamId, deviceId: current.deviceId, name, size };
  const id = fileKey(grant);
  return withCredentialWrite(fileDatabase, async () => {
    if (await storage.get<FileGrant>(fileDatabase, id)) throw Error('Shared file already exists');
    if ((await storage.list(fileDatabase)).length >= 128) throw Error('Shared file limit reached');
    await current.assertCurrent();
    await assertOwner();
    writePrivateCredentialFile(filePath(id), { version: 1, ...grant, content } satisfies SavedFile);
    await current.assertCurrent();
    await storage.put(fileDatabase, id, grant);
  });
}

export async function readSharedCredentialFile(storage: FileStorageManager, context: ToolExecutionContext,
  expectedTeamId: string, id: string) {
  const current = await scope(storage, context, true);
  if (current.team.teamId !== expectedTeamId) throw Error('Shared file scope changed');
  const grant = await storage.get<FileGrant>(fileDatabase, id);
  if (!grant || !ownsSharedFile(current, grant, id)) return null;
  const file = readPrivateCredentialFile<SavedFile>(filePath(id));
  if (!file || file.version !== 1 || !ownsSharedFile(current, file, id) || file.size !== grant.size ||
      typeof file.content !== 'string') return null;
  await current.assertCurrent();
  return { name: file.name, content: file.content };
}

/** Metadata only, restricted to this owner's grants on this original device. */
export async function listLocalCredentials(storage: FileStorageManager, context: ToolExecutionContext,
  service?: string, username?: string, ownerRead = false) {
  const current = await scope(storage, context, ownerRead);
  const keys = await storage.list(database);
  if (keys.length > 128) throw Error('Bounded credential listing required');
  const credentials: { website: string; username: string; source_device_id: string; description?: string }[] = [];
  for (const key of keys) {
    const grant = await storage.get<Grant>(database, key);
    if (!grant || grant.ownerId !== current.owner.ownerId || grant.teamId !== current.team.teamId ||
        grant.deviceId !== current.deviceId ||
        key !== grantKey(grant.ownerId, grant.teamId, grant.service, grant.username) ||
        (service && grant.service !== service) ||
        (username && grant.username?.toLowerCase() !== username.toLowerCase())) continue;
    credentials.push({ website: grant.service, username: grant.username ?? '', source_device_id: grant.deviceId, description: grant.description });
  }
  await current.assertCurrent();
  return { credentials, team_id: current.team.teamId, source_device_id: current.deviceId };
}

/** Owner-authenticated settings edit of an existing shared copy. */
export async function updateSharedPassword(storage: FileStorageManager, context: ToolExecutionContext,
  service: string, username: string | undefined, expectedTeamId: string, password: string | undefined,
  assertOwner: () => Promise<void>, description?: string) {
  const current = await scope(storage, context, true);
  if (current.team.teamId !== expectedTeamId || password === undefined && description === undefined ||
      password !== undefined && (!password.trim() || password.length > 8192) ||
      !isDeviceCredentialService(service) && !username) throw Error('Shared password scope changed');
  const key = grantKey(current.owner.ownerId, current.team.teamId, service, username);
  await withCredentialWrite(key, async () => {
    if (password !== undefined && !await readLocalSharedDeviceCredential(storage, context, service, expectedTeamId, username))
      throw Error('The shared password is no longer available');
    const grant = await storage.get<Grant>(database, key);
    if (!grant || grant.ownerId !== current.owner.ownerId || grant.teamId !== current.team.teamId ||
        grant.deviceId !== current.deviceId || grant.service !== service ||
        grant.username?.toLowerCase() !== username?.toLowerCase()) throw Error('Shared password grant changed');
    await current.assertCurrent();
    await assertOwner();
    if (password !== undefined) writePrivateCredentialFile(credentialPath(grant.ownerId, grant.teamId, service, username),
      { version: 1, ...grant, password } satisfies SavedCredential);
    if (description !== undefined) await storage.put(database, key, { ...grant, description: description || undefined });
  });
}

/** Revoke this source's shared copy; never modify the original account or Keychain. */
export async function deleteLocalCredential(storage: FileStorageManager, context: ToolExecutionContext,
  service: string, username?: string, settings?: { teamId: string; assertOwner: () => Promise<void> }) {
  const current = await scope(storage, context, Boolean(settings));
  if (settings && current.team.teamId !== settings.teamId) throw Error('Shared password scope changed');
  const key = grantKey(current.owner.ownerId, current.team.teamId, service, username);
  return withCredentialWrite(key, async () => {
    await current.assertCurrent();
    const grant = await storage.get<Grant>(database, key);
    if (!grant) return { deleted: false };
    if (grant.ownerId !== current.owner.ownerId || grant.teamId !== current.team.teamId ||
        grant.deviceId !== current.deviceId || grant.service !== service ||
        grant.username?.toLowerCase() !== username?.toLowerCase())
      throw Error('Credential sharing grant changed');
    const file = credentialPath(grant.ownerId, grant.teamId, service, username);
    // Validate private ownership, permissions and symlink policy before removing.
    const saved = readPrivateCredentialFile<SavedCredential>(file);
    if (saved && (saved.ownerId !== grant.ownerId || saved.teamId !== grant.teamId ||
        saved.deviceId !== grant.deviceId || saved.service !== service ||
        saved.username?.toLowerCase() !== username?.toLowerCase()))
      throw Error('Saved credential scope changed');
    await current.assertCurrent();
    await settings?.assertOwner();
    if (saved) unlinkSync(file);
    await storage.delete(database, key);
    await current.assertCurrent();
    return { deleted: true };
  });
}

/** Migrate only this owner's existing explicit grants, never dump the Keychain. */
export async function exportKeychainCredentials(storage: FileStorageManager, context: ToolExecutionContext) {
  const current = await scope(storage, context);
  const keys = await storage.list(database);
  if (keys.length > 128) throw Error('Bounded credential migration required');
  let exported = 0, unavailable = 0;
  for (const key of keys) {
    await current.assertCurrent();
    const grant = await storage.get<Grant>(database, key);
    if (!grant || grant.ownerId !== current.owner.ownerId || grant.teamId !== current.team.teamId ||
        grant.deviceId !== current.deviceId ||
        key !== grantKey(grant.ownerId, grant.teamId, grant.service, grant.username)) continue;
    if (!grant.keychainItem || !grant.keychainAccount) continue;
    try {
      await withCredentialWrite(key, async () => {
        await current.assertCurrent();
        const latest = await storage.get<Grant>(database, key);
        // A concurrent update/delete must not be undone by an old import.
        if (JSON.stringify(latest) !== JSON.stringify(grant)) return;
        const password = await readKeychain(grant.keychainItem!, grant.keychainAccount!, context.abortSignal);
        await current.assertCurrent();
        writePrivateCredentialFile(credentialPath(grant.ownerId, grant.teamId, grant.service, grant.username),
          { version: 1, ownerId: grant.ownerId, teamId: grant.teamId, deviceId: grant.deviceId,
            service: grant.service, username: grant.username, password } satisfies SavedCredential);
        exported++;
      });
    } catch {
      context.abortSignal?.throwIfAborted();
      unavailable++;
    }
  }
  await current.assertCurrent();
  return { exported, unavailable, team_id: current.team.teamId,
    source_device_id: current.deviceId, requires_source_online: true };
}

export async function readLocalSharedDeviceCredential(storage: FileStorageManager, context: ToolExecutionContext,
  service: string, expectedTeamId?: string, username?: string): Promise<SharedDeviceCredential | null> {
  if (!isDeviceCredentialService(service) && !username) throw Error('Exact shared account required');
  const current = await scope(storage, context, true);
  if (expectedTeamId && current.team.teamId !== expectedTeamId) throw Error('Credential team changed');
  const grant = await storage.get<Grant>(database, grantKey(current.owner.ownerId, current.team.teamId, service, username));
  if (!grant) return null;
  if (grant.ownerId !== current.owner.ownerId || grant.teamId !== current.team.teamId ||
      grant.deviceId !== current.deviceId || grant.service !== service ||
      grant.username?.toLowerCase() !== username?.toLowerCase()) {
    throw Error('Credential sharing grant changed');
  }
  const saved = readPrivateCredentialFile<SavedCredential>(
    credentialPath(current.owner.ownerId, current.team.teamId, service, username));
  if (!saved) return null;
  if (saved.version !== 1 || saved.ownerId !== current.owner.ownerId ||
      saved.teamId !== current.team.teamId || saved.deviceId !== current.deviceId ||
      saved.service !== service || saved.username?.toLowerCase() !== username?.toLowerCase() ||
      typeof saved.password !== 'string' ||
      !saved.password || saved.password.length > 8192) throw Error('Saved credential scope changed');
  await current.assertCurrent();
  return { password: saved.password, source: 'team-file:' + current.deviceId };
}

/** No recursion: peers execute get_shared, which reads only explicit local grants.
 * A failed, revoked or unpaired device is never replaced by an untrusted route. */
export async function readTeamDeviceCredential(storage: FileStorageManager, context: ToolExecutionContext,
  service: string, username?: string, sourceDeviceId?: string): Promise<SharedDeviceCredential | null> {
  context = { ...context, abortSignal: context.abortSignal
    ? AbortSignal.any([context.abortSignal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) };
  const current = await scope(storage, context);
  if (sourceDeviceId && !current.team.computers.some(peer => peer.deviceId === sourceDeviceId)) return null;
  if (!sourceDeviceId || sourceDeviceId === current.deviceId) {
    const local = await readLocalSharedDeviceCredential(storage, context, service, current.team.teamId, username);
    if (local || sourceDeviceId) return local;
  }
  const roster = await privateEmployeeRoster(storage, context, current.team, sourceDeviceId);
  const found: SharedDeviceCredential[] = [];
  let unavailable = roster.unavailable.some(peer => !sourceDeviceId || !peer.device_id || peer.device_id === sourceDeviceId);
  for (const employee of roster.employees.filter(peer => !peer.local && (!sourceDeviceId || peer.deviceId === sourceDeviceId))) {
    try {
      const result = await executePrivateEmployeeTool(storage, employee, 'p1_passwords',
        { action: 'get_shared', website: service, team_id: current.team.teamId,
          ...(username === undefined ? {} : { username }),
          x_aglit_ai_tool_reason: 'Read explicitly shared device credential' }, context, current.team);
      // Only the canonical structured result is accepted; never parse arbitrary
      // text/legacy tool output or forward a peer's diagnostics with a secret.
      const value = result._meta?.result;
      if (value?.success === true && value.website === service && typeof value.password === 'string' &&
          value.password.length > 0 && value.password.length <= 8192 &&
          value.team_id === current.team.teamId && value.source_device_id === employee.deviceId &&
          (username === undefined || value.username?.toLowerCase() === username.toLowerCase())) {
        found.push({ password: value.password, source: 'team-file:' + employee.deviceId });
      } else if (value?.reason !== 'credential_not_configured') unavailable = true;
    } catch {
      context.abortSignal?.throwIfAborted();
      unavailable = true;
    }
  }
  await current.assertCurrent();
  if (new Set(found.map(value => value.password)).size > 1) throw Error('Conflicting shared device credentials');
  if (found.length) return found[0];
  if (unavailable) throw Error('Enrolled credential source unavailable; restore its existing pairing or connection');
  return null;
}
