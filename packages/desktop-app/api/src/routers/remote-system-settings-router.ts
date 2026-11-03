import { BaseRouter } from '../utils/base-router';
import { createGetSystemUserSettingsHandler } from './system-router';

/** Mounted only behind the existing authenticated encrypted remote surface. */
export const createRemoteSystemSettingsRouter = () => {
  const router = new BaseRouter({ prefix: 'system', mode: 'rest' });
  router.registerRoute({
    path: '/user-settings',
    method: 'GET',
    handler: createGetSystemUserSettingsHandler(),
  });
  return router.getRouter();
};
