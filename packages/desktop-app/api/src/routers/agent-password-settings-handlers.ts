import { createHash, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { isNativeHistoryIpcRequest } from '../middleware/native-history-routing';
import { readInstalledDesktopOwner } from '../services/provider/installed-desktop-owner';
import { readComputerUseHistoryOwner } from '../services/provider/computer-use-history-owner';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import {
  isDeviceCredentialService, listLocalCredentials, readLocalSharedDeviceCredential, updateSharedPassword,
} from '../services/devices/team-device-credentials';
import {
  listLocalSettingsPasswords, readLocalSettingsPassword,
} from '../services/tool/first-party-providers/system/tools/passwords-tool';

const idPattern = /^[a-f0-9]{64}$/;
const teamPattern = /^[A-Za-z0-9._:-]{1,128}$/;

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
    const body = req.body;
    if (!read && (!body || typeof body !== 'object' || Array.isArray(body) ||
        typeof body.id !== 'string' || !idPattern.test(body.id) ||
        (body.action === 'reveal' ? Object.keys(body).sort().join(',') !== 'action,id' :
         body.action !== 'update' || Object.keys(body).sort().join(',') !== 'action,id,password' ||
         typeof body.password !== 'string' || !body.password.trim() || body.password.length > 8192 ||
         /[\x00-\x1f\x7f]/.test(body.password)))) {
      return res.status(400).json({ error: 'Invalid password settings input' });
    }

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
        website: item.website, username: item.username, shared: true,
      })) ?? [];
      const entries = [...(teamId === undefined ? listLocalSettingsPasswords().map(item => ({ ...item, shared: false })) : []), ...sharedEntries]
        .map(item => ({
          ...item, canEdit: item.shared,
          id: createHash('sha256').update(JSON.stringify([original.ownerId, deviceId, employeeId,
            item.shared ? shared?.team_id : null, item.website, item.username])).digest('hex'),
        })).sort((a, b) => a.website.localeCompare(b.website) || a.username.localeCompare(b.username));

      if (read) {
        await assertCurrent();
        return res.json({ deviceId, teamId: shared?.team_id, passwords: entries });
      }
      const entry = entries.find(row => row.id === body.id);
      if (!entry) return res.status(404).json({ error: 'Password is no longer available' });
      await assertCurrent();
      const username = isDeviceCredentialService(entry.website) ? undefined : entry.username;
      if (body.action === 'update') {
        if (!entry.shared || !shared) return res.status(403).json({ error: 'Use the original password source to change this entry' });
        await updateSharedPassword(storage, context, entry.website, username, shared.team_id, body.password, assertCurrent);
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
