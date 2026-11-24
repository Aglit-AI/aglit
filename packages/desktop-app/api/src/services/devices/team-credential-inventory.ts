// Project page Credentials tab: which team-shared developer credentials exist,
// where they come from and whether this computer has them. Metadata only:
// service, account name, source device, file counts and times. Never values.
// Peers answer p1_passwords list (metadata of their own shares) over the
// enrolled private channel; nothing is read from or stored in the cloud.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { deviceCredentialServices, listLocalCredentials } from './team-device-credentials';
import { executePrivateEmployeeTool, privateEmployeeRoster } from './private-employee-tools';
import { teamGitKeyFile, teamGitService, teamGitUsername } from './team-git-access';
import { sourceStore, teamDeployStore } from './team-deploy-credentials';

type Share = { website: string; username: string; description?: string };
type Computer = { device_id: string; name?: string; local: boolean; state: 'available' | 'unavailable'; shares: Share[]; message?: string };
export type CredentialFolder = { name: string; local_path: string; role: string; enabled: boolean };

const deployService = 'aglit-deploy';
const category = (share: Share) => share.website === teamGitService ? 'github'
  : share.website === deployService ? 'deploy'
    : (deviceCredentialServices as readonly string[]).includes(share.website) || share.website === 'remotedesktop.google.com' ? 'device' : 'account';
// Deploy secrets are shared as many parts plus an index; one row says it all.
const summarize = (shares: Share[]) => {
  const deploy = shares.filter(share => share.website === deployService);
  const rest = shares.filter(share => share.website !== deployService).map(share => ({ ...share, category: category(share) }));
  return deploy.length ? [...rest, { website: deployService, username: `${deploy.filter(share => share.username !== 'index').length} part(s)`, category: 'deploy' }] : rest;
};

async function count(root: string, depth = 3): Promise<{ files: number; newest?: string }> {
  let files = 0, newest = 0;
  const walk = async (directory: string, level: number) => {
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory() && level < depth) await walk(full, level + 1);
      else if (entry.isFile()) {
        files++;
        const stat = await fs.stat(full).catch(() => null);
        if (stat && stat.mtimeMs > newest) newest = stat.mtimeMs;
      }
      if (files > 2000) return;
    }
  };
  await walk(root, 0);
  return { files, ...(newest ? { newest: new Date(newest).toISOString() } : {}) };
}

async function modified(file: string) {
  const stat = await fs.stat(file).catch(() => null);
  return stat ? { present: true, modified: stat.mtime.toISOString() } : { present: false };
}

export async function inspectTeamCredentials(storage: FileStorageManager, context: ToolExecutionContext, folders: CredentialFolder[]) {
  const deviceId = getLocalSessionDeviceId();
  const team = await currentEnrollmentTeam(storage, deviceId, true).catch(() => null);
  const computers: Computer[] = [];
  let teamId: string | undefined;
  try {
    const local = await listLocalCredentials(storage, context, undefined, undefined, true);
    teamId = local.team_id;
    computers.push({ device_id: deviceId, local: true, state: 'available', shares: local.credentials.map(({ website, username, description }) => ({ website, username, description })) });
  } catch (error) {
    computers.push({ device_id: deviceId, local: true, state: 'unavailable', shares: [], message: error instanceof Error ? error.message.slice(0, 200) : 'Not in an enrolled team' });
  }
  if (team && teamId) {
    const signal = AbortSignal.timeout(20_000);
    const peerContext = { ...context, abortSignal: context.abortSignal ? AbortSignal.any([context.abortSignal, signal]) : signal };
    const roster = await privateEmployeeRoster(storage, peerContext, team).catch(() => null);
    const peers = (roster?.employees ?? []).filter(employee => !employee.local);
    const answers = await Promise.all(peers.map(async employee => {
      try {
        const result = await executePrivateEmployeeTool(storage, employee, 'p1_passwords',
          { action: 'list', team_id: teamId, x_aglit_ai_tool_reason: 'List shared credential metadata for the Credentials tab' }, peerContext, team);
        const value = result._meta?.result;
        const rows = Array.isArray(value?.credentials) ? value.credentials : null;
        if (!rows) return { device_id: employee.deviceId, name: employee.name, local: false, state: 'unavailable' as const, shares: [], message: 'Did not list its shares' };
        return { device_id: employee.deviceId, name: employee.name, local: false, state: 'available' as const,
          shares: rows.slice(0, 128).filter((row: any) => typeof row?.website === 'string')
            .map((row: any) => ({ website: String(row.website).slice(0, 200), username: String(row.username ?? '').slice(0, 200),
              ...(typeof row.description === 'string' ? { description: row.description.slice(0, 200) } : {}) })) };
      } catch (error) {
        return { device_id: employee.deviceId, name: employee.name, local: false, state: 'unavailable' as const, shares: [],
          message: error instanceof Error ? error.message.slice(0, 200) : 'Offline' };
      }
    }));
    // One row per computer; the roster may list several employees on one device.
    for (const answer of answers) {
      const seen = computers.find(computer => computer.device_id === answer.device_id);
      if (!seen) computers.push(answer);
      else if (seen.state === 'unavailable' && answer.state === 'available') Object.assign(seen, answer);
    }
    for (const peer of team.computers) {
      if (!computers.some(computer => computer.device_id === peer.deviceId)) {
        computers.push({ device_id: peer.deviceId, name: (peer as { name?: string }).name, local: false, state: 'unavailable', shares: [], message: 'No reachable employee' });
      }
    }
  }
  const legacyKey = await modified(teamGitKeyFile());
  return {
    team_id: teamId ?? null,
    this_device_id: deviceId,
    computers: computers.map(computer => ({ ...computer, shares: summarize(computer.shares) })),
    github: {
      service: teamGitService, username: teamGitUsername,
      shared_by: computers.filter(computer => computer.shares.some(share => share.website === teamGitService && share.username === teamGitUsername)).map(computer => computer.device_id),
      // Automatic copying into this file was turned off (8bb50c7f22); a copy left behind does not grant access.
      legacy_key_file: legacyKey,
    },
    deploy: {
      shared_by: computers.filter(computer => computer.shares.some(share => share.website === deployService)).map(computer => computer.device_id),
      source_store: await count(sourceStore(), 1),
      team_store: await count(teamDeployStore(), 1),
    },
    folders: await Promise.all(folders.map(async folder => ({ name: folder.name, role: folder.role, enabled: folder.enabled,
      ...(folder.role === 'share' ? await count(folder.local_path) : {}) }))),
  };
}
