import { describe, expect, it } from '@jest/globals';
import { Hono } from 'hono';

import userManagementApp, {
  createPushNotificationManagementWorkerDependencies,
  createRemoteComputerWorkerDependencies,
  createWorkspaceManagementWorkerDependencies,
} from '../user-management-worker';
import { createRemoteComputerWorker } from '../remote-computer-worker';
import { createPushNotificationManagementWorker } from '../push-notification-management-worker';
import { createWorkspaceManagementWorker } from '../workspace-management-worker';

const normalizeRouteKey = (method: string, path: string): string =>
  `${method.toUpperCase()} ${path}`;
const app = new Hono();
const remoteComputerApp = createRemoteComputerWorker(createRemoteComputerWorkerDependencies());
const pushNotificationManagementApp = createPushNotificationManagementWorker(
  createPushNotificationManagementWorkerDependencies()
);
const workspaceManagementApp = createWorkspaceManagementWorker(
  createWorkspaceManagementWorkerDependencies()
);

app.route('/', userManagementApp);
app.route('/', remoteComputerApp);
app.route('/', pushNotificationManagementApp);
app.route('/', workspaceManagementApp);
app.route('/api/users', userManagementApp);
app.route('/api/users', remoteComputerApp);
app.route('/api/users', pushNotificationManagementApp);
app.route('/api/users', workspaceManagementApp);

describe('public api route registration', () => {
  it('registers the typed user tool execution client path', () => {
    const routeKeys = new Set(
      app.routes
        .filter(route => route.method.toUpperCase() !== 'ALL')
        .map(route => normalizeRouteKey(route.method, route.path))
    );

    expect(routeKeys.has('POST /api/users/me/agents/:agentId/tools/execute')).toBe(true);
  });
});
