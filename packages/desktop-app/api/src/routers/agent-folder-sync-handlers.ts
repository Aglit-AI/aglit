import { readInstalledDesktopOwner } from '../services/provider/installed-desktop-owner';
import { container } from 'tsyringe';
import { SystemSettingsService } from '../services/system-settings-service';
import { readComputerUseHistoryOwner } from '../services/provider/computer-use-history-owner';
import Ajv from 'ajv';
import { Router, type Request, type RequestHandler } from 'express';
import type { RuntimeApi } from '@aglit-ai/types';
import { RUNTIME_API_ROUTE_DEFS, RUNTIME_API_COMPONENT_SCHEMAS } from '@aglit-ai/types/generated/runtime-api-types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { folderSync } from '../services/devices/folder-sync-service';
import { managementRecords } from '../services/devices/folder-sync-management.cjs';

const nativeOwners = new WeakMap<object, () => Promise<void>>();
/** Only the original native IPC dispatcher may bind this private owner capability. */
export async function admitNativeFolderSync(req: Request, storage: FileStorageManager) {
  const settings = container.resolve(SystemSettingsService);
  const deviceId = getLocalSessionDeviceId();
  await settings.admitLocalExecution();
  const readOwner = async () => await readComputerUseHistoryOwner(storage.userDataPath, deviceId, req.params.employeeId) ??
    await readInstalledDesktopOwner(storage, deviceId, req.params.employeeId);
  const owner = await readOwner();
  if (!owner) throw Error('Original registered native owner required');
  const binding = JSON.stringify(owner);
  nativeOwners.set(req, async () => {
    await settings.admitLocalExecution();
    if (getLocalSessionDeviceId() !== deviceId ||
        JSON.stringify(await readOwner()) !== binding)
      throw Error('Original native owner changed');
  });
}

const ajv = new Ajv({ strict: false });
ajv.addFormat('uuid', {type:'string',validate:(value:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)});
const validators = Object.fromEntries(['configureAgentFolderSync', 'runAgentFolderSync'].map(operation => [operation,
  ajv.compile({ ...RUNTIME_API_ROUTE_DEFS[operation as keyof typeof RUNTIME_API_ROUTE_DEFS].requestBodySchema, components: { schemas: RUNTIME_API_COMPONENT_SCHEMAS } }),
]));

type AsyncRequestHandler = (req: Parameters<RequestHandler>[0], res: Parameters<RequestHandler>[1]) => Promise<void>;

export function createAgentFolderSyncHandlers(storage: FileStorageManager, authorize: (req: Request) => (() => Promise<void>) | null): Record<'get' | 'configure' | 'run' | 'exchange', AsyncRequestHandler> {
  const handler = (operation: string | undefined, action: (service: ReturnType<typeof folderSync>, scope: Awaited<ReturnType<ReturnType<typeof folderSync>['scope']>>, body: any, teamId: string | undefined, nativeOwner: boolean) => Promise<unknown>): AsyncRequestHandler =>
    async (req, res) => {
      const assertCurrent = authorize(req) ?? nativeOwners.get(req);
      if (!assertCurrent) { res.status(403).json({ error: 'Original employee owner required' }); return; }
      if (Object.keys(req.query).some(key => !['employeeId', 'deviceId', 'teamId'].includes(key)) ||
          (operation ? !validators[operation](req.body) : req.body && Object.keys(req.body).length)) {
        res.status(400).json({ error: 'Invalid or unknown folder synchronization input' }); return;
      }
      try {
        await assertCurrent();
        const remote = req as RemoteAccessRequest;
        const admitted = customerGuestConsoleReceipt(req) ?? remote.authorizedDeviceSettingsScope ?? remote.authorizedAgentSettingsScope;
        const service = folderSync(storage);
        const deviceId = admitted && 'primaryLaptopDeviceId' in admitted && typeof admitted.primaryLaptopDeviceId === 'string' ? admitted.primaryLaptopDeviceId : getLocalSessionDeviceId();
        const scope = await service.scope(req.params.employeeId, deviceId);
        const teamId = req.query.teamId;
        if (teamId !== undefined && (typeof teamId !== 'string' || !/^(?:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}|personal:[a-f0-9]{64})$/.test(teamId))) throw Error('Valid project team required');
        const result = await action(service, scope, req.body, teamId as string | undefined, nativeOwners.has(req));
        await assertCurrent(); res.setHeader('Cache-Control', 'no-store'); res.json(result);
      } catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : 'Folder synchronization unavailable' }); }
    };
  return {
    get: handler(undefined, (service, scope, _body, teamId) => service.list(scope, teamId)),
    configure: handler('configureAgentFolderSync', async (service, scope, body: RuntimeApi.ConfigureAgentFolderSyncInput, teamId) => {
      await service.configure(scope, body.folders, teamId); return service.list(scope, teamId);
    }),
    run: handler('runAgentFolderSync', async (service, scope, body: RuntimeApi.RunAgentFolderSyncInput, teamId, nativeOwner) => {
      if (!managementRecords(await service.engine.records(), scope, teamId).some(record => record.folder.id === body.folder_id)) throw Error('Project is not in the selected team');
      await service.engine.run(scope, body.folder_id, body.source_authentication, body.resolve_paths, nativeOwner); return service.list(scope, teamId);
    }),
    exchange: async (req, res) => {
      const assertCurrent = authorize(req) ?? nativeOwners.get(req);
      if (!assertCurrent) { res.sendStatus(403); return; }
      try { await assertCurrent(); } catch { res.sendStatus(403); return; }
      res.status(410).json({error:'File replication has been retired. Open the registered SMB project.'});
    },
  };
}

// Called only behind the existing authenticated, encrypted remote channel.
export function createRemoteAgentFolderSyncRouter(storage: FileStorageManager): Router {
  const router = Router();
  const handlers = createAgentFolderSyncHandlers(storage, req => {
    const remote = req as RemoteAccessRequest;
    const owner = remote.authorizedAgentSettingsScope ?? remote.authorizedDeviceSettingsScope;
    if (!owner || owner.employeeId !== req.params.employeeId) return null;
    return () => owner.assertCurrent();
  });
  router.get('/:employeeId/folder-sync', handlers.get);
  router.put('/:employeeId/folder-sync', handlers.configure);
  router.post('/:employeeId/folder-sync/run', handlers.run);
  router.post('/:employeeId/folder-sync/exchange', handlers.exchange);
  return router;
}
