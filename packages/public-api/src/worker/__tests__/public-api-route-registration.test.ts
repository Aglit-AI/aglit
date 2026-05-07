import { describe, expect, it } from '@jest/globals';
import { Hono } from 'hono';

import userManagementApp, {
  createPushNotificationManagementWorkerDependencies,
  createWorkspaceManagementWorkerDependencies,
} from '../user-management-worker';
import { createPushNotificationManagementWorker } from '../push-notification-management-worker';
import { createWorkspaceManagementWorker } from '../workspace-management-worker';

const normalizeRouteKey = (method: string, path: string): string =>
  `${method.toUpperCase()} ${path}`;
const app = new Hono();
const pushNotificationManagementApp = createPushNotificationManagementWorker(
  createPushNotificationManagementWorkerDependencies()
);
const workspaceManagementApp = createWorkspaceManagementWorker(
  createWorkspaceManagementWorkerDependencies()
);

app.route('/', userManagementApp);
app.route('/', pushNotificationManagementApp);
app.route('/', workspaceManagementApp);
app.route('/api/users', userManagementApp);
app.route('/api/users', pushNotificationManagementApp);
app.route('/api/users', workspaceManagementApp);

describe('public api route registration', () => {
  it('does not register legacy top-level runtime paths', () => {
    const routeKeys = new Set(
      app.routes
        .filter(route => route.method.toUpperCase() !== 'ALL')
        .map(route => normalizeRouteKey(route.method, route.path))
    );

    expect(routeKeys.has('POST /api/users/me/agents/:agentId/tools/execute')).toBe(false);
    expect(routeKeys.has('GET /api/users/me/agents')).toBe(false);
  });
});
