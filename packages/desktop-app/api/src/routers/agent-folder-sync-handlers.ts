import { createHash } from 'node:crypto';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { readInstalledDesktopOwner } from '../services/provider/installed-desktop-owner';
import { container } from 'tsyringe';
import { SystemSettingsService } from '../services/system-settings-service';
import { readComputerUseHistoryOwner } from '../services/provider/computer-use-history-owner';
import Ajv from 'ajv';
import { Router, type Request, type RequestHandler } from 'express';
import type { RuntimeApi } from '@aglit-ai/types';
import { RUNTIME_API_ROUTE_DEFS, RUNTIME_API_COMPONENT_SCHEMAS } from '@aglit-ai/types/generated/runtime-api-types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { customerGuestConsoleReceipt } from '../middleware/customer-guest-console-authorization';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { folderSync } from '../services/devices/folder-sync-service';
import { managementRecords, identityRecords } from '../services/devices/folder-sync-management.cjs';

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
const validators = Object.fromEntries(['configureAgentFolderSync', 'runAgentFolderSync', 'exchangeFolderSync'].map(operation => [operation,
  ajv.compile({ ...RUNTIME_API_ROUTE_DEFS[operation as keyof typeof RUNTIME_API_ROUTE_DEFS].requestBodySchema, components: { schemas: RUNTIME_API_COMPONENT_SCHEMAS } }),
]));

let exchangeTimingWindow = 0;
let exchangeTimingCount = 0;
let exchangeTimingObserved = false;
if (process.env.NODE_ENV === 'development' && process.env.AGLIT_DEV_SOURCE_ROOT)
  console.info('[FolderSyncTiming]', { phase: 'handler-loaded', elapsedMs: 0 });
function reportExchangePhase(phase: 'authorize' | 'scope' | 'action' | 'reauthorize' | 'total' | 'observed', started: number): void {
  const elapsedMs = Math.round(performance.now() - started);
  if (elapsedMs < 1000 && phase !== 'observed') return;
  const now = Date.now();
  if (now - exchangeTimingWindow >= 60000) { exchangeTimingWindow = now; exchangeTimingCount = 0; }
  if (exchangeTimingCount++ >= 12) return;
  if(process.env.AGLIT_DEV_USER_DATA_PATH)void appendFile(
    path.join(process.env.AGLIT_DEV_USER_DATA_PATH,'logs','perf.log'),
    JSON.stringify({event:'DevFolderSyncHandlerPhase',observedAt:now,phase,elapsedMs})+'\n','utf8').catch(()=>{});
  console.info('[FolderSyncTiming]', { phase, elapsedMs });
}

type AsyncRequestHandler = (req: Parameters<RequestHandler>[0], res: Parameters<RequestHandler>[1]) => Promise<void>;

export function createAgentFolderSyncHandlers(storage: FileStorageManager, authorize: (req: Request) => (() => Promise<void>) | null): Record<'get' | 'configure' | 'run' | 'exchange', AsyncRequestHandler> {
  const handler = (operation: string | undefined, action: (service: ReturnType<typeof folderSync>, scope: Awaited<ReturnType<ReturnType<typeof folderSync>['scope']>>, body: any, teamId?: string, sender?: string) => Promise<unknown>): AsyncRequestHandler =>
    async (req, res) => {
      const assertCurrent = authorize(req) ?? nativeOwners.get(req);
      if (!assertCurrent) { res.status(403).json({ error: 'Original employee owner required' }); return; }
      if (Object.keys(req.query).some(key => !['employeeId', 'deviceId', 'teamId'].includes(key)) ||
          (operation ? !validators[operation](req.body) : req.body && Object.keys(req.body).length)) {
        res.status(400).json({ error: 'Invalid or unknown folder synchronization input' }); return;
      }
      const timing = operation === 'exchangeFolderSync' && process.env.NODE_ENV === 'development' && Boolean(process.env.AGLIT_DEV_SOURCE_ROOT);
      const started = timing ? performance.now() : 0;
      let phaseStarted = started;
      const phase = (name: 'authorize' | 'scope' | 'action' | 'reauthorize') => {
        if (timing) { reportExchangePhase(name, phaseStarted); phaseStarted = performance.now(); }
      };
      try {
        await assertCurrent(); phase('authorize');
        const remote = req as RemoteAccessRequest;
        const admitted = customerGuestConsoleReceipt(req) ?? remote.authorizedDeviceSettingsScope ?? remote.authorizedAgentSettingsScope;
        const service = folderSync(storage);
        const deviceId = admitted && 'primaryLaptopDeviceId' in admitted && typeof admitted.primaryLaptopDeviceId === 'string' ? admitted.primaryLaptopDeviceId : getLocalSessionDeviceId();
        const scope = await service.scope(req.params.employeeId, deviceId); phase('scope');
        if (timing && !exchangeTimingObserved) { exchangeTimingObserved = true; reportExchangePhase('observed', started); }
        const teamId = req.query.teamId;
        if (teamId !== undefined && (typeof teamId !== 'string' || !/^(?:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}|personal:[a-f0-9]{64})$/.test(teamId))) throw Error('Valid project team required');
        const signingKey=getAuthenticatedRemoteChannel(req)?.kind==='viewer'?remote.remoteSession?.signingPublicKey:undefined;
        const sender=typeof signingKey==='string'&&signingKey.length>0&&signingKey.length<=16384?createHash('sha256').update(signingKey).digest('hex'):undefined;
        const result = await action(service, scope, req.body, teamId as string | undefined, sender); phase('action');
        await assertCurrent(); phase('reauthorize'); res.setHeader('Cache-Control', 'no-store'); res.json(result);
      } catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : 'Folder synchronization unavailable' }); }
      finally { if (timing) reportExchangePhase('total', started); }
    };
  return {
    get: handler(undefined, (service, scope, _body, teamId) => service.list(scope, teamId)),
    configure: handler('configureAgentFolderSync', async (service, scope, body: RuntimeApi.ConfigureAgentFolderSyncInput, teamId) => {
      await service.configure(scope, body.folders, teamId); return service.list(scope, teamId);
    }),
    run: handler('runAgentFolderSync', async (service, scope, body: RuntimeApi.RunAgentFolderSyncInput, teamId) => {
      if (!managementRecords(await service.engine.records(), scope, teamId).some(record => record.folder.id === body.folder_id)) throw Error('Project is not in the selected team');
      await service.engine.run(scope, body.folder_id, body.source_authentication, body.resolve_paths); return service.list(scope, teamId);
    }),
    exchange: handler('exchangeFolderSync', async (service, scope, body: RuntimeApi.FolderSyncExchangeInput, _teamId, sender) => {
      if(body.account_group_id){
        // The authenticated owner and existing group enrollment choose the local
        // replica. Historical peer routing IDs cannot select a different owner.
        const {record}=await service.account.admission(body.account_group_id);
        await service.authorize(record.scope);
        const {account_group_id:_,...exchange}=body;
        return service.engine.exchange(record.scope,{...exchange,folder_id:record.folder.id},sender);
      }
      // Account groups can retain their original employee ID on this replica.
      // Resolve only folders already visible to this original owner/agent/device;
      // the public folder ID never supplies authority to select another scope.
      const records = identityRecords(await service.engine.records(), scope).filter(record =>
        record.folder.id === body.folder_id && record.folder.enabled);
      if (records.length !== 1) throw Error('Source folder is unavailable or ambiguous');
      await service.authorize(records[0].scope);
      return service.engine.exchange(records[0].scope, body,sender);
    }),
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
