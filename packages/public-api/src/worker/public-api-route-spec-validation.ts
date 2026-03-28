import { PUBLIC_API_RUNTIME_ROUTE_DEFINITIONS } from '@aglit-ai/public-api-client';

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

const USER_ROUTE_EXEMPTIONS = new Set<string>([
  'PUT /api/users/me',
  'DELETE /api/users/me',
  'DELETE /api/users/:userId/agents/:agentId',
  'PUT /api/users/:userId/agents/:agentId/info',
  'PUT /api/users/:userId/agents/:agentId/picture',
  'DELETE /api/users/:userId/agents/:agentId/info',
  'POST /api/users/me/remote-access',
  'DELETE /api/users/me/remote-access',
  'GET /api/users/me/remote-access',
  'GET /api/users/me/default-workspace',
  'GET /api/users/me/chats/:sessionId',
  'GET /api/users/me/aglits/company-allowlist',
  'POST /api/users/me/aglits/company-allowlist',
  'PUT /api/users/me/aglits/references/:workspaceId',
  'POST /api/users/me/aglits/references/:workspaceId/refresh',
  'DELETE /api/users/me/aglits/references/:workspaceId',
]);

const COMPANY_ROUTE_EXEMPTIONS = new Set<string>([
  'POST /api/companies/memberships',
  'POST /api/companies/aglits/proposals',
  'GET /api/companies/aglits/proposals',
  'POST /api/companies/aglits/proposals/:proposalId/approve',
  'POST /api/companies/aglits/proposals/:proposalId/reject',
]);

const SUBSCRIPTION_ROUTE_EXEMPTIONS = new Set<string>([
  'GET /api/subscriptions/webhook',
  'POST /api/subscriptions/webhook',
]);

const normalizeRouteKey = (method: string, path: string): string =>
  `${method.toUpperCase()} ${path}`;

const buildExpectedRouteKeys = (): Set<string> => {
  const expected = new Set<string>();
  for (const route of PUBLIC_API_RUNTIME_ROUTE_DEFINITIONS) {
    const prefix = route.target === 'api' ? '/api' : '';
    for (const method of route.methods) {
      expected.add(normalizeRouteKey(method, `${prefix}${route.path}`));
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
  topLevelRouteKeys: ['POST /api/demo-requests'],
  topLevelExemptRouteKeys: ['POST /auth/apple/callback', 'GET /health'],
  serviceConfigs: [
    {
      label: 'users',
      routes: [] as RouteLike[],
      mapPath: (path: string) => (path.startsWith('/auth/') ? path : `/api/users${path}`),
      exemptRouteKeys: USER_ROUTE_EXEMPTIONS,
    },
    {
      label: 'companies',
      routes: [] as RouteLike[],
      mapPath: (path: string) => `/api/companies${path}`,
      exemptRouteKeys: COMPANY_ROUTE_EXEMPTIONS,
    },
    {
      label: 'subscriptions',
      routes: [] as RouteLike[],
      mapPath: (path: string) => `/api/subscriptions${path}`,
      exemptRouteKeys: SUBSCRIPTION_ROUTE_EXEMPTIONS,
    },
  ],
} as const;
