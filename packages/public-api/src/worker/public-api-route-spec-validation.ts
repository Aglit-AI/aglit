import { PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS } from '@aglit-ai/types/generated/public-api-types';
import { hasEditionFeature } from '../../../edition-spi/index.js';

type RouteLike = {
  method: string;
  path: string;
};

type RouteValidationConfig = {
  label: string;
  routes: RouteLike[];
  mapPath: (path: string) => string;
  expectedRouteKeys: () => Set<string>;
};

const withServicePrefix = (path: string, prefix: string): string =>
  path.startsWith(prefix) ? path : `${prefix}${path}`;

const normalizeRouteKey = (method: string, path: string): string =>
  `${method.toUpperCase()} ${path}`;

const buildExpectedRouteKeys = (): Set<string> => {
  const expected = new Set<string>();
  for (const route of PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS) {
    for (const method of route.methods) {
      expected.add(normalizeRouteKey(method, route.externalPath));
    }
  }
  return expected;
};

const buildExpectedRouteKeysForPrefix = (prefix: string): Set<string> => {
  const expected = new Set<string>();
  for (const route of PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS) {
    if (!route.externalPath.startsWith(prefix)) {
      continue;
    }
    for (const method of route.methods) {
      expected.add(normalizeRouteKey(method, route.externalPath));
    }
  }
  return expected;
};

const buildExpectedRouteKeysForTarget = (target: 'root' | 'api'): Set<string> => {
  const expected = new Set<string>();
  for (const route of PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS) {
    if (route.target !== target) {
      continue;
    }
    for (const method of route.methods) {
      expected.add(normalizeRouteKey(method, route.externalPath));
    }
  }
  return expected;
};

/**
 * Team routes marked `x-aglit-edition: ee` that a core build may leave
 * unregistered. With the team edition registered, every spec route must be
 * served. A core build that still serves them is accepted as well.
 */
const buildOptionalEditionRouteKeys = (): Set<string> => {
  const optional = new Set<string>();
  if (hasEditionFeature('teams')) return optional;
  for (const route of PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS) {
    if (!('edition' in route) || route.edition !== 'ee') continue;
    for (const method of route.methods) optional.add(normalizeRouteKey(method, route.externalPath));
  }
  return optional;
};

const collectRegisteredRouteKeys = (config: RouteValidationConfig): Set<string> => {
  const registered = new Set<string>();
  for (const route of config.routes) {
    const method = route.method.toUpperCase();
    if (method === 'ALL') {
      continue;
    }
    registered.add(normalizeRouteKey(method, config.mapPath(route.path)));
  }
  return registered;
};

export const validatePublicApiRouteSpecCoverage = (options: {
  topLevelRouteKeys: Iterable<string>;
  serviceConfigs: RouteValidationConfig[];
}): void => {
  const expectedRouteKeys = buildExpectedRouteKeys();
  const registeredRouteKeys = new Set<string>();
  const unexpectedRouteKeys: string[] = [];

  for (const routeKey of options.topLevelRouteKeys) {
    registeredRouteKeys.add(routeKey);
    if (!expectedRouteKeys.has(routeKey)) {
      unexpectedRouteKeys.push(`[top-level] ${routeKey}`);
    }
  }

  for (const config of options.serviceConfigs) {
    const routeKeys = collectRegisteredRouteKeys(config);
    const expectedForConfig = config.expectedRouteKeys();
    for (const routeKey of routeKeys) {
      registeredRouteKeys.add(routeKey);
      if (expectedForConfig.has(routeKey)) {
        continue;
      }
      unexpectedRouteKeys.push(`[${config.label}] ${routeKey}`);
    }
  }

  const optionalRouteKeys = buildOptionalEditionRouteKeys();
  const missingRouteKeys = Array.from(expectedRouteKeys).filter(
    routeKey => !registeredRouteKeys.has(routeKey) && !optionalRouteKeys.has(routeKey)
  );

  if (unexpectedRouteKeys.length === 0 && missingRouteKeys.length === 0) {
    return;
  }

  const message = [
    'Public API route registration does not match the typed spec.',
    unexpectedRouteKeys.length > 0
      ? `Unexpected registered routes:\n${unexpectedRouteKeys
          .sort()
          .map(route => `- ${route}`)
          .join('\n')}`
      : null,
    missingRouteKeys.length > 0
      ? `Spec routes missing from worker registration:\n${missingRouteKeys
          .sort()
          .map(route => `- ${route}`)
          .join('\n')}`
      : null,
  ]
    .filter(Boolean)
    .join('\n\n');

  throw new Error(message);
};

export const PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG = {
  topLevelRouteKeys: [
    'GET /setup/local-employee',
    'HEAD /setup/local-employee',
    'GET /api/downloads/customer/mac',
    'GET /api/downloads/customer/mac/factories/:archiveName',
    'GET /api/downloads/customer/mac/versions/:version/assets/:assetName',
    'GET /api/downloads/customer/windows',
    'GET /api/downloads/customer/windows/versions/:version/assets/:assetName',
    'POST /api/device-recovery/restarts',
    'POST /api/device-recovery/poll',
    'POST /api/device-recovery/result',
    'POST /api/devices/heartbeat',
    'GET /api/devices/relay',
    'POST /api/demo-requests',
    'POST /auth/apple/callback',
    'POST /auth/session/sync',
    'POST /auth/web-handoff/redeem',
    'GET /health',
    'GET /remote-access/api/pipelines',
    'GET /remote-access/api/webrtc/turn-credentials',
    // The consolidated remote authorization middleware terminates these signed requests.
    'GET /remote-access/api/teams/:teamId/autopilot',
    'POST /remote-access/api/teams/:teamId/autopilot',
    'GET /remote-access/api/teams/:teamId/invite-link',
    'POST /remote-access/api/teams/:teamId/invite-link',
    'GET /users/me/remote-pipeline-devices',
    'POST /remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions',
    'DELETE /remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId',
    'POST /remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/tracks',
    'PUT /remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/renegotiate',
    'PUT /remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/tracks/close',
    'POST /remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/establish',
    'POST /remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels',
    'PUT /remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/update',
    'PUT /remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/close',
    'GET /remote-access/api/devices/:deviceId/chats/:sessionId/remote-desktop/realtime/agents/:employeeId/orchestration',
  ],
  serviceConfigs: [
    {
      label: 'users-root',
      routes: [] as RouteLike[],
      mapPath: (path: string) => path,
      expectedRouteKeys: () => buildExpectedRouteKeysForTarget('root'),
    },
    {
      label: 'users-api',
      routes: [] as RouteLike[],
      mapPath: (path: string) => withServicePrefix(path, '/api/users'),
      expectedRouteKeys: () => buildExpectedRouteKeysForPrefix('/api/users/'),
    },
    {
      label: 'companies',
      routes: [] as RouteLike[],
      mapPath: (path: string) => withServicePrefix(path, '/api/companies'),
      expectedRouteKeys: () => buildExpectedRouteKeysForPrefix('/api/companies/'),
    },
    {
      label: 'subscriptions',
      routes: [] as RouteLike[],
      mapPath: (path: string) => withServicePrefix(path, '/api/subscriptions'),
      expectedRouteKeys: () => buildExpectedRouteKeysForPrefix('/api/subscriptions/'),
    },
    {
      label: 'models',
      routes: [] as RouteLike[],
      mapPath: (path: string) =>
        withServicePrefix(path === '/*' ? '/:proxyPath' : path, '/api/models'),
      expectedRouteKeys: () => buildExpectedRouteKeysForPrefix('/api/models/'),
    },
    {
      label: 'subdomains',
      routes: [] as RouteLike[],
      mapPath: (path: string) => withServicePrefix(path, '/api/subdomains'),
      expectedRouteKeys: () => buildExpectedRouteKeysForPrefix('/api/subdomains/'),
    },
  ],
} as const;
