import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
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
type Grant = { ownerId: string; teamId: string; deviceId: string; service: DeviceCredentialService;
  keychainItem: string; keychainAccount: string };
export type SharedDeviceCredential = { password: string; source: string };

export function isDeviceCredentialService(value: unknown): value is DeviceCredentialService {
  return deviceCredentialServices.includes(value as DeviceCredentialService);
}
const grantKey = (ownerId: string, teamId: string, service: string) =>
  createHash('sha256').update(JSON.stringify([ownerId, teamId, service])).digest('hex');

async function scope(storage: FileStorageManager, context: ToolExecutionContext) {
  if (!context.employeeId || !context.sessionId) throw Error('Original employee session required');
  context.abortSignal?.throwIfAborted();
  const owner = await currentModelOwner(storage), deviceId = getLocalSessionDeviceId();
  const team = await currentEnrollmentTeam(storage, deviceId, true);
  if (!team?.computers.some(peer => peer.deviceId === deviceId)) throw Error('Current enrolled team required');
  const assertCurrent = async () => {
    context.abortSignal?.throwIfAborted();
    const current = await currentModelOwner(storage);
    const latest = await currentEnrollmentTeam(storage, deviceId, true);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId ||
        getLocalSessionDeviceId() !== deviceId || !latest || latest.teamId !== team.teamId ||
        JSON.stringify(latest.computers) !== JSON.stringify(team.computers)) {
      throw Error('Credential sharing account or enrollment changed');
    }
  };
  return { owner, deviceId, team, assertCurrent };
}

/** Secret bytes stay in the OS vault and the sealed employee channel. Persist only
 * the explicit sharing grant, never the value, a command string or stderr. */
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
  service: DeviceCredentialService, keychainItem: string, keychainAccount: string) {
  const current = await scope(storage, context);
  await readKeychain(keychainItem, keychainAccount, context.abortSignal);
  await current.assertCurrent();
  const grant: Grant = { ownerId: current.owner.ownerId, teamId: current.team.teamId,
    deviceId: current.deviceId, service, keychainItem, keychainAccount };
  await storage.put(database, grantKey(grant.ownerId, grant.teamId, service), grant);
  await current.assertCurrent();
  return { team_id: grant.teamId, source_device_id: grant.deviceId, requires_source_online: true };
}

export async function readLocalSharedDeviceCredential(storage: FileStorageManager, context: ToolExecutionContext,
  service: DeviceCredentialService, expectedTeamId?: string): Promise<SharedDeviceCredential | null> {
  const current = await scope(storage, context);
  if (expectedTeamId && current.team.teamId !== expectedTeamId) throw Error('Credential team changed');
  const grant = await storage.get<Grant>(database, grantKey(current.owner.ownerId, current.team.teamId, service));
  if (!grant) return null;
  if (grant.ownerId !== current.owner.ownerId || grant.teamId !== current.team.teamId ||
      grant.deviceId !== current.deviceId || grant.service !== service ||
      typeof grant.keychainItem !== 'string' || typeof grant.keychainAccount !== 'string') {
    throw Error('Credential sharing grant changed');
  }
  const password = await readKeychain(grant.keychainItem, grant.keychainAccount, context.abortSignal);
  await current.assertCurrent();
  return { password, source: 'team-keychain:' + current.deviceId };
}

/** No recursion: peers execute get_shared, which reads only explicit local grants.
 * A failed, revoked or unpaired device is never replaced by an untrusted route. */
export async function readTeamDeviceCredential(storage: FileStorageManager, context: ToolExecutionContext,
  service: DeviceCredentialService): Promise<SharedDeviceCredential | null> {
  context = { ...context, abortSignal: context.abortSignal
    ? AbortSignal.any([context.abortSignal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) };
  const current = await scope(storage, context);
  const local = await readLocalSharedDeviceCredential(storage, context, service, current.team.teamId);
  if (local) return local;
  const roster = await privateEmployeeRoster(storage, context, current.team);
  const found: SharedDeviceCredential[] = [];
  let unavailable = roster.unavailable.length > 0;
  for (const employee of roster.employees.filter(peer => !peer.local)) {
    try {
      const result = await executePrivateEmployeeTool(storage, employee, 'p1_passwords',
        { action: 'get_shared', website: service, team_id: current.team.teamId,
          x_aglit_ai_tool_reason: 'Read explicitly shared device credential' }, context, current.team);
      // Only the canonical structured result is accepted; never parse arbitrary
      // text/legacy tool output or forward a peer's diagnostics with a secret.
      const value = result._meta?.result;
      if (value?.success === true && value.website === service && typeof value.password === 'string' &&
          value.password.length > 0 && value.password.length <= 8192 &&
          value.team_id === current.team.teamId && value.source_device_id === employee.deviceId) {
        found.push({ password: value.password, source: 'team-keychain:' + employee.deviceId });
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
