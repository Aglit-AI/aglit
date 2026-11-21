import { createHash, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { isNativeHistoryIpcRequest } from '../middleware/native-history-routing';
import { readInstalledDesktopOwner } from '../services/provider/installed-desktop-owner';
import { readComputerUseHistoryOwner } from '../services/provider/computer-use-history-owner';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { currentModelOwner } from '../services/provider/user-model-connections';
import { getPublicApiBaseUrl } from '../config/remote-config';
import { createBearerAuthHeaders } from '../utils/public-api-client';
import {
  createSharedCredentialFile, createSharedPassword, deleteLocalCredential, isDeviceCredentialService, listLocalCredentials,
  listSharedCredentialFiles, maxSharedCredentialFileBytes, readLocalSharedDeviceCredential,
  readSharedCredentialFile, updateSharedPassword,
} from '../services/devices/team-device-credentials';
import {
  listLocalSettingsPasswords, normalizeWebsite, readLocalSettingsPassword,
} from '../services/tool/first-party-providers/system/tools/passwords-tool';

const idPattern = /^[a-f0-9]{64}$/;
const teamPattern = /^[A-Za-z0-9._:-]{1,128}$/;

const validSecret = (value: unknown): value is string => typeof value === 'string' &&
  !!value.trim() && value.length <= 8192 && !/[\x00-\x1f\x7f]/.test(value);
const validLabel = (value: unknown, length: number): value is string => typeof value === 'string' &&
  !!value.trim() && value.length <= length && !/[\x00-\x1f\x7f]/.test(value);
const validDescription = (value: unknown): value is string => value === '' || validLabel(value, 500);
const validName = (value: unknown): value is string => validLabel(value, 200) &&
  value === value.trim() && value !== '.' && value !== '..' && !/[\\/:]/.test(value);

type SettingsAction =
  | { action: 'reveal' | 'download_file' | 'delete'; id: string }
  | { action: 'update'; id: string; password?: string; description?: string }
  | { action: 'create_credential'; website: string; username: string; password: string; description?: string }
  | { action: 'upload_file'; name: string; content: string };

function settingsAction(value: unknown): SettingsAction | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const body = value as Record<string, unknown>;
  const keys = Object.keys(body).sort().join(',');
  const id = typeof body.id === 'string' && idPattern.test(body.id) ? body.id : undefined;
  switch (body.action) {
    case 'reveal':
    case 'delete':
    case 'download_file':
      if (keys === 'action,id' && id) return { action: body.action, id };
      return;
    case 'update': {
      const password = validSecret(body.password) ? body.password : undefined;
      const description = validDescription(body.description) ? body.description.trim() : undefined;
      if (id && (keys === 'action,id,password' && password || keys === 'action,description,id' && description !== undefined ||
          keys === 'action,description,id,password' && password && description !== undefined))
        return { action: body.action, id, password, description };
      return;
    }
    case 'create_credential': {
      const website = validLabel(body.website, 300) ? normalizeWebsite(body.website) : null;
      const description = typeof body.description === 'string' ? body.description.trim() : undefined;
      if ((keys === 'action,password,username,website' || keys === 'action,description,password,username,website' &&
          validDescription(description)) && website && validSecret(body.password) &&
          (validLabel(body.username, 300) || body.username === '' && isDeviceCredentialService(website))) {
        return { action: body.action, website, username: body.username.trim(), password: body.password, description: description || undefined };
      }
      return;
    }
    case 'upload_file':
      if (keys === 'action,content,name' && validName(body.name) && typeof body.content === 'string' &&
          body.content.length > 0 && body.content.length <= Math.ceil(maxSharedCredentialFileBytes / 3) * 4)
        return { action: body.action, name: body.name, content: body.content };
  }
}

async function canManageTeam(storage: FileStorageManager, ownerId: string, teamId: string, deviceId: string) {
  const owner = await currentModelOwner(storage);
  if (owner.ownerId !== ownerId) return false;
  const response = await fetch(new URL('/api/team/access', getPublicApiBaseUrl()), {
    headers: createBearerAuthHeaders(owner.token), signal: AbortSignal.timeout(6000),
    redirect: 'error', cache: 'no-store',
  });
  if (!response.ok) return false;
  const view = await response.json() as { teams?: { teamId: string; canManage: boolean; agents?: { deviceId: string }[] }[] };
  return Array.isArray(view.teams) && view.teams.some(team => team.teamId === teamId && team.canManage === true &&
    Array.isArray(team.agents) && team.agents.some(agent => agent.deviceId === deviceId));
}

export function createAgentPasswordSettingsHandlers(storage: FileStorageManager) {
  const handle = (read: boolean) => async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const remote = (req as RemoteAccessRequest).authorizedAgentSettingsScope;
    const employeeId = req.params.employeeId;
    const deviceId = getLocalSessionDeviceId();
    if ((!remote && !isNativeHistoryIpcRequest(req)) || remote && (
      remote.employeeId !== employeeId || remote.primaryLaptopDeviceId !== deviceId
    )) return res.status(403).json({ error: 'Original employee device owner required' });

    const teamId = req.query.teamId;
    if (Object.keys(req.query).some(key => !['deviceId', 'employeeId', 'teamId'].includes(key)) ||
        teamId !== undefined && (typeof teamId !== 'string' || !teamPattern.test(teamId)) ||
        read && req.body && Object.keys(req.body).length) {
      return res.status(400).json({ error: 'Invalid password settings input' });
    }
    const body = read ? undefined : settingsAction(req.body);
    if (!read && !body) return res.status(400).json({ error: 'Invalid password settings input' });
    if (body && ['create_credential', 'upload_file', 'download_file'].includes(body.action) && !teamId)
      return res.status(400).json({ error: 'Select a team' });

    try {
      const owner = () => readComputerUseHistoryOwner(storage.userDataPath, deviceId, employeeId)
        .then(value => value ?? readInstalledDesktopOwner(storage, deviceId, employeeId));
      await remote?.assertCurrent();
      const original = await owner();
      if (!original) return res.status(403).json({ error: 'Original employee device owner required' });
      const assertCurrent = async () => {
        await remote?.assertCurrent();
        if (req.aborted || res.destroyed || deviceId !== getLocalSessionDeviceId() ||
            JSON.stringify(await owner()) !== JSON.stringify(original))
          throw Error('Password owner changed');
      };
      const context = { id: randomUUID(), employeeId, userId: original.ownerId };
      // A team-filtered request requires the enrolled team to match. The supplied
      // ID only narrows the result. The original account and enrollment grant access.
      const shared = await listLocalCredentials(storage, context, undefined, undefined, true)
        .catch(error => {
          if (teamId !== undefined || error.message !== 'Current enrolled team required') throw error;
          return null;
        });
      if (teamId !== undefined && shared?.team_id !== teamId)
        return res.status(403).json({ error: 'Password team scope changed' });

      const sharedEntries = shared?.credentials.map(item => ({
        website: item.website, username: item.username, description: item.description, shared: true,
      })) ?? [];
      const entries = [...(teamId === undefined ? listLocalSettingsPasswords().map(item => ({ ...item, shared: false })) : []), ...sharedEntries]
        .map(item => ({
          ...item, canEdit: item.shared, canDelete: item.shared,
          id: createHash('sha256').update(JSON.stringify([original.ownerId, deviceId, employeeId,
            item.shared ? shared?.team_id : null, item.website, item.username])).digest('hex'),
        })).sort((a, b) => a.website.localeCompare(b.website) || a.username.localeCompare(b.username));

      if (!body) {
        const files = typeof teamId === 'string' ? await listSharedCredentialFiles(storage, context, teamId) : undefined;
        await assertCurrent();
        return res.json({ deviceId, teamId: shared?.team_id, passwords: entries, files, supportsAdd: Boolean(shared?.team_id) });
      }
      if (body.action === 'create_credential' || body.action === 'upload_file' || body.action === 'download_file') {
        if (typeof teamId !== 'string' || !await canManageTeam(storage, original.ownerId, teamId, deviceId))
          return res.status(403).json({ error: 'Team administrator required' });
        await assertCurrent();
        if (body.action === 'create_credential')
          await createSharedPassword(storage, context, body.website, body.username, teamId, body.password, assertCurrent, body.description);
        else if (body.action === 'upload_file')
          await createSharedCredentialFile(storage, context, teamId, body.name, body.content, assertCurrent);
        else {
          const file = await readSharedCredentialFile(storage, context, teamId, body.id);
          await assertCurrent();
          if (!file) return res.status(404).json({ error: 'File is no longer available' });
          return res.json({ success: true, ...file });
        }
        await assertCurrent();
        return res.json({ success: true });
      }
      const entry = entries.find(row => row.id === body.id);
      if (!entry) return res.status(404).json({ error: 'Password is no longer available' });
      await assertCurrent();
      const username = isDeviceCredentialService(entry.website) ? undefined : entry.username;
      if (body.action === 'delete') {
        if (!entry.shared || !shared) return res.status(403).json({ error: 'Use the original password source to remove this entry' });
        const result = await deleteLocalCredential(storage, context, entry.website, username, { teamId: shared.team_id, assertOwner: assertCurrent });
        await assertCurrent();
        if (!result.deleted) return res.status(404).json({ error: 'Password is no longer available' });
        return res.json({ success: true });
      }
      if (body.action === 'update') {
        if (!entry.shared || !shared) return res.status(403).json({ error: 'Use the original password source to change this entry' });
        await updateSharedPassword(storage, context, entry.website, username, shared.team_id, body.password, assertCurrent, body.description);
        await assertCurrent();
        return res.json({ success: true });
      }
      const credential = entry.shared && shared
        ? await readLocalSharedDeviceCredential(storage, context, entry.website, shared.team_id, username)
        : readLocalSettingsPassword(entry.website, entry.username);
      await assertCurrent();
      if (!credential) return res.status(404).json({ error: 'Password is no longer available' });
      return res.json({ success: true, password: credential.password });
    } catch {
      return res.status(409).json({ error: 'Passwords are unavailable for this device' });
    }
  };
  return { list: handle(true), action: handle(false) };
}
