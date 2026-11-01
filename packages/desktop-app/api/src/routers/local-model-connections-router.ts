import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types/generated/runtime-api-types';
import { container } from 'tsyringe';
import { BaseRouter } from '../utils/base-router';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { SystemSettingsService } from '../services/system-settings-service';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import { userModelConnections } from '../services/provider/user-model-connections';
import { getAppBaseUrl } from '../config/remote-config';
import { validateModelOperation } from './model-connections-router';

/** Local settings use the same original-window admission as Anywhere Access.
 * No employee/tool request or remote request can mint that desktop receipt. */
export function createLocalModelConnectionsRouter(storage: FileStorageManager) {
  if (RUNTIME_API_ROUTE_DEFS.getLocalModelHostSettings?.desktopSettingsOnly !== true || RUNTIME_API_ROUTE_DEFS.publishLocalModelEndpoint?.desktopSettingsOnly !== true || RUNTIME_API_ROUTE_DEFS.saveLocalModelAccountPool?.desktopSettingsOnly !== true)
    throw Error('Original Desktop model settings admission metadata is unavailable');
  const router = new BaseRouter({ prefix: 'models', executionScopeDefault: 'local-control' });
  router.registerRoute({ path: '/local-pool', method: 'PUT', handler: async (req,res) => {
    try { validateModelOperation('saveLocalModelAccountPool', req.body); }
    catch { res.status(400).json({error:'Invalid model account pool'}); return; }
    try { res.json(await (await userModelConnections(storage)).savePool(req.body)); }
    catch (error) { res.status(/^Model connections changed/.test(error instanceof Error ? error.message : '') ? 409 : 403).json({error:'Model account pool changed or is unavailable'}); }
  } });
  router.registerRoute({ path: '/local-settings', method: 'GET', handler: async (_req,res) => {
    try {
      const service = await userModelConnections(storage);
      const settings = container.resolve(SystemSettingsService);
      const config = await settings.getSettings();
      const access = await container.resolve<RemoteAccessService>('RemoteAccessService').getUserRemoteAccessInfo({repairManagedTunnel:false});
      res.json({ snapshot: await service.snapshot(), anywhere_access: {
        enabled: config.enableAnywhereAccess === true,
        connected: config.enableAnywhereAccess === true && access.enabled && Boolean(access.tunnelUrl),
        require_two_factor: await settings.isAnywhereAccessTwoFactorRequired(),
        console_url: new URL('/employees/' + encodeURIComponent(config.remoteAccessDeviceId || ''),getAppBaseUrl()).href,
      } });
    } catch { res.status(503).json({error:'Sign in on this computer to manage shared models.'}); }
  } });
  router.registerRoute({ path: '/local-publication', method: 'PUT', handler: async (req,res) => {
    try { validateModelOperation('publishLocalModelEndpoint',req.body); }
    catch { res.status(400).json({error:'Invalid model sharing settings'});return; }
    try {
      const settings = await container.resolve(SystemSettingsService).getSettings();
      if (req.body.published && !settings.enableAnywhereAccess) {
        res.status(403).json({error:'Enable Anywhere Access on this computer before sharing models.'});return;
      }
      const service = await userModelConnections(storage);
      res.json(await service.publish(req.body));
    } catch(error) {
      const conflict = /^Model connections changed/.test(error instanceof Error ? error.message : '');
      res.status(conflict ? 409 : 403).json({error:conflict?'Model settings changed. Refresh and try again.':'This model cannot be shared. Reconnect its account and try again.'});
    }
  } });
  return router.getRouter();
}
