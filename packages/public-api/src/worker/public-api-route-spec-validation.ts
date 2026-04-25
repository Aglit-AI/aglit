import { PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS } from '@aglit-ai/types/generated/public-api-types';

type RouteLike = {
  method: string;
  path: string;
};

type RouteValidationConfig = {
  label: string;
  routes: RouteLike[];
  mapPath: (path: string) => string;
  exemptRouteKeys?: Iterable<string>;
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
  topLevelExemptRouteKeys?: Iterable<string>;
  serviceConfigs: RouteValidationConfig[];
}): void => {
  const expectedRouteKeys = buildExpectedRouteKeys();
  const topLevelExemptRouteKeys = new Set(options.topLevelExemptRouteKeys ?? []);
  const registeredRouteKeys = new Set<string>();
  const unexpectedRouteKeys: string[] = [];

  for (const routeKey of options.topLevelRouteKeys) {
    registeredRouteKeys.add(routeKey);
    if (!expectedRouteKeys.has(routeKey) && !topLevelExemptRouteKeys.has(routeKey)) {
      unexpectedRouteKeys.push(`[top-level] ${routeKey}`);
    }
  }

  for (const config of options.serviceConfigs) {
    const exemptRouteKeys = new Set(config.exemptRouteKeys ?? []);
    const routeKeys = collectRegisteredRouteKeys(config);
    for (const routeKey of routeKeys) {
      registeredRouteKeys.add(routeKey);
      if (expectedRouteKeys.has(routeKey) || exemptRouteKeys.has(routeKey)) {
        continue;
      }
      unexpectedRouteKeys.push(`[${config.label}] ${routeKey}`);
    }
  }

  const missingRouteKeys = Array.from(expectedRouteKeys).filter(
    routeKey => !registeredRouteKeys.has(routeKey)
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
  topLevelRouteKeys: ['POST /api/demo-requests', 'POST /auth/apple/callback', 'GET /health'],
  topLevelExemptRouteKeys: [] as string[],
  serviceConfigs: [
    {
      label: 'users-root',
      routes: [] as RouteLike[],
      mapPath: (path: string) => path,
      exemptRouteKeys: [
        'GET /me/workspaces/persistent-device',
        'GET /me/workspaces/persistent-device/connection',
        'POST /me/workspaces/persistent-device/ensure',
        'GET /me/devices/scoped/company-config',
        'POST /me/devices/scoped/company-config',
      ],
    },
    {
      label: 'users-api',
      routes: [] as RouteLike[],
      mapPath: (path: string) => withServicePrefix(path, '/api/users'),
      exemptRouteKeys: [
        'GET /api/users/me/workspaces/persistent-device',
        'GET /api/users/me/workspaces/persistent-device/connection',
        'POST /api/users/me/workspaces/persistent-device/ensure',
        'GET /api/users/me/devices/scoped/company-config',
        'POST /api/users/me/devices/scoped/company-config',
      ],
    },
    {
      label: 'companies',
      routes: [] as RouteLike[],
      mapPath: (path: string) => withServicePrefix(path, '/api/companies'),
    },
    {
      label: 'spoof',
      routes: [] as RouteLike[],
      mapPath: (path: string) => withServicePrefix(path, '/api/spoof'),
    },
    {
      label: 'subscriptions',
      routes: [] as RouteLike[],
      mapPath: (path: string) => withServicePrefix(path, '/api/subscriptions'),
    },
  ],
} as const;
