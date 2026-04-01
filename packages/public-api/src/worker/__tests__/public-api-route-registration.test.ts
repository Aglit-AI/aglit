import { describe, expect, it } from '@jest/globals';

import userManagementApp from '../user-management-worker';

const normalizeRouteKey = (method: string, path: string): string => `${method.toUpperCase()} ${path}`;

describe('public api route registration', () => {
  it('registers the typed user tool execution client path', () => {
    const routeKeys = new Set(
      userManagementApp.routes
        .filter(route => route.method.toUpperCase() !== 'ALL')
        .map(route => normalizeRouteKey(route.method, `/api/users${route.path}`))
    );

    expect(routeKeys.has('POST /api/users/me/agents/:agentId/tools/execute')).toBe(true);
  });
});
