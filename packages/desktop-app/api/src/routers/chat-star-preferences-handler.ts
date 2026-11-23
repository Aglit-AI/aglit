import type { Request, Response } from 'express';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { assertNativeHistoryRequestAccess } from '../middleware/native-history-routing';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { resolveNativeSessionHistory } from '../services/provider/codex-session-history';

type StarRow = { employeeId: string; sessionId: string; starred: 0 | 1; changedAt: number };
const chatIdentifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

export function createChatStarPreferencesHandler(storage: FileStorageManager) {
  return async (req: Request, res: Response) => {
    const remote = req as RemoteAccessRequest;
    const viewerEmail = remote.remoteUser?.email?.trim().toLowerCase();
    const deviceId = remote.authorizedSessionEventScope?.deviceId;
    const employeeId = remote.employeeId;
    res.setHeader('Cache-Control', 'private, no-store');
    if (!viewerEmail || (await import('../middleware/remote-api-access-security-middleware')).isWorkerApiKeyIdentityEmail(viewerEmail) || !deviceId ||
        deviceId !== getLocalSessionDeviceId() || deviceId !== req.query.deviceId ||
        !employeeId || employeeId !== req.query.employeeId || !chatIdentifier.test(employeeId)) {
      return res.status(403).json({ error: 'Authenticated chat device scope required' });
    }
    const format = (row: StarRow) => ({ ...row, deviceId, starred: row.starred === 1 });
    const assertChatAccess = async (sessionId: string) => {
      const native = await resolveNativeSessionHistory(storage, sessionId, employeeId, { readOnly: true });
      if (native) await native.scope.assertCurrent();
      else assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId,
        authorizedEmployeeId: employeeId, requirePersistedScope: true });
      await assertNativeHistoryRequestAccess(req, storage, { employeeId,
        sourceSessionId: native?.scope.sourceSessionId ?? sessionId });
    };
    if (req.method === 'GET') {
      const { after, chatId } = req.query;
      if (chatId !== undefined) {
        if (after !== undefined || typeof chatId !== 'string' || !chatIdentifier.test(chatId)) {
          return res.status(400).json({ error: 'Invalid star chat' });
        }
        try { await assertChatAccess(chatId); }
        catch { return res.status(403).json({ error: 'Chat history access denied' }); }
        try {
          const row = await storage.taskRuntime<StarRow | null>('chat.stars.v2.get', {
            viewerEmail, employeeId, sessionId: chatId,
          });
          return res.json({ choices: row ? [format(row)] : [] });
        } catch {
          return res.status(503).json({ error: 'Device chat star storage unavailable' });
        }
      }
      let cursor: Pick<StarRow, 'starred' | 'changedAt' | 'sessionId'> | undefined;
      if (after !== undefined) {
        if (typeof after !== 'string' || after.length > 300) {
          return res.status(400).json({ error: 'Invalid star cursor' });
        }
        const [flag, timestamp, ...rest] = after.split(':');
        const sessionId = rest.join(':');
        const changedAt = Number(timestamp);
        if ((flag !== '0' && flag !== '1') || !/^\d+$/.test(timestamp ?? '') ||
            !Number.isSafeInteger(changedAt) || !chatIdentifier.test(sessionId)) {
          return res.status(400).json({ error: 'Invalid star cursor' });
        }
        cursor = { starred: flag === '1' ? 1 : 0, changedAt, sessionId };
      }
      try {
        await assertNativeHistoryRequestAccess(req, storage, { employeeId });
      } catch {
        return res.status(403).json({ error: 'Chat history access denied' });
      }
      try {
        const rows = await storage.taskRuntime<StarRow[]>('chat.stars.v2.list', {
          viewerEmail, employeeId, cursor, limit: 101,
        });
        const page = rows.slice(0, 100);
        const last = page.at(-1);
        return res.json({ choices: page.map(format),
          ...(last && rows.length > page.length
            ? { nextCursor: `${last.starred}:${last.changedAt}:${last.sessionId}` } : {}),
        });
      } catch {
        return res.status(503).json({ error: 'Device chat star storage unavailable' });
      }
    }
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => !['chatId', 'starred', 'importViewerEmail'].includes(key)) ||
        typeof body.chatId !== 'string' || !chatIdentifier.test(body.chatId) ||
        typeof body.starred !== 'boolean' ||
        (body.importViewerEmail !== undefined && body.importViewerEmail !== viewerEmail)) {
      return res.status(400).json({ error: 'Explicit chat and star choice required' });
    }
    const sessionId = body.chatId as string;
    try {
      await assertChatAccess(sessionId);
    } catch {
      return res.status(403).json({ error: 'Chat history access denied' });
    }
    try {
      return res.json(format(await storage.taskRuntime<StarRow>('chat.stars.v2.set', {
        viewerEmail, employeeId, sessionId, starred: body.starred,
        importIfMissing: body.importViewerEmail !== undefined,
      })));
    } catch {
      return res.status(503).json({ error: 'Device chat star storage unavailable' });
    }
  };
}
