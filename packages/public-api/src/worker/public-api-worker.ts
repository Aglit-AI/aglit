import { DEVICE_CHANNEL_PATH, openDeviceChannel } from './remote-access/device-channel';
import { beginWebRtcSignalingDiagnostic } from './remote-access/webrtc-signaling-diagnostics';
import { privateDevOriginEnv } from '../auth/private-dev-origin';
import { createAccountAuthRoutes, createNativeAccountAuthRoutes, handleBuiltinNativeCallback } from '../auth/provider-routes';
import { deploymentPolicy, validateDeploymentEnvironment, isConfiguredInstallationHostname, isSameHostedEnvironmentOrigin, type DeploymentEnv } from '../auth/deployment';
import { getAppBaseUrl } from './remote-access/http-security';
import { isLoopbackHostname, loadStaticChatTemplate } from './remote-access/static-shell';
import { desktopOAuthCallbackTarget } from '../../../host-setup-shared/src/contracts/desktop-oauth-callback.cjs';
import type { MobileBillingEnv } from './mobile-subscription-service';
import { gameSignIn } from './game-sign-in';
import { handlePrivateSites, normalizeSitesLoginCookies } from './sites-integration';
import { isSitesHostname } from './sites-catalog';
import { teamManagementApp } from './team-management-worker';
import { isTeamManagementRequest, authorizeTeamManagementActor } from './team-management-access';
import { unpackPublicApiHttpConfig } from './public-api-http-config';
import { localKvUsageMiddleware } from './local-kv-usage';
import { requestKvMiddleware } from './request-kv';
import { pipelineApp, isRetiredCloudPipelineRequest, retiredCloudPipelineResponse, isPipelineRequest, isPipelinePageRequest, authorizePipelineActor } from './pipeline-worker';
import { isStandaloneEmailLoginRequest, renderStandaloneSignIn } from './standalone-site-login';
import { canonicalPipelinePagePath, pipelinePageRedirect } from './pipeline-catalog';
import type { PipelineEnv } from './pipeline-env';
import {
  RemoteAuthenticationUnavailableError,
  remoteAuthenticationUnavailableResponse,
} from './remote-access/session-validation';
/**
 * Main Public API Worker - Cloudflare Worker Entry Point
 *
 * This is the main entry point that mounts all service-specific workers.
 * Each service handles its own path prefix for clean separation of concerns.
 */

import {
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS,
  getAllowedLocalAppOrigins,
  getAllowedLocalDesktopOrigins,
  getAllowedLocalPublicApiOrigins,
  getLocalAppPublicOrigin,
  isLocalDevHostname,
  isBrowserHostedAppHostname,
} from '@aglit-ai/types';
import { Hono, type Context } from 'hono';
import { invitationPublicSurfaces } from './invitation-public-surfaces';
import userManagementApp, {
  userManagementApiOnlyApp,
  USER_WORKER_PUBLIC_ROUTES,
  createAuthenticatedPublicApiWorkerDependencies,
  createPushNotificationManagementWorkerDependencies,
  ensureUserManagementAuthServices,
  requireAuth,
  authorizeChatStarDevices,
} from './user-management-worker';
import { createChatStarWorker } from './chat-star-worker';
import { createOpenedChatWorker } from './opened-chat-worker';
import companyManagementApp from './company-management-worker';
import subscriptionManagementApp from './subscription-management-worker';
import { publicSubdomainManagementApp } from './subdomain-management-worker';
import pushNotificationApp from './push-notification-worker';
import {
  createPushNotificationManagementWorker,
  hashPushEncryptedAssetToken,
  PUSH_ENCRYPTED_ASSET_PREFIX,
} from './push-notification-management-worker';
import { createPublicCustomerDownloadWorker } from './customer-download-worker';
import { createModelsWorker } from './models-worker';
import { readAuthenticatedModelBody } from './model-request-body';
import {
  PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG,
  validatePublicApiRouteSpecCoverage,
} from './public-api-route-spec-validation';

// Import Cloudflare Workers types
import type {
  AnalyticsEngineDataset,
  DurableObjectNamespace,
  KVNamespace,
  R2Bucket,
} from '@cloudflare/workers-types';
import { createHash } from 'node:crypto';
import { teamExtension, teamFeaturesUnavailable } from './team-extension';
import {
  applyRemoteAccessApiRoutes,
  type RemoteAccessApiVariables,
} from './remote-access-api-worker';
import { createRequestObservabilityMiddleware } from './middleware/request-observability';
import { getGmailSendFromEmail, hasGmailSendCredentials, sendGmailRawMessage } from './gmail-send-service';
import {
  buildRouteMatcher,
  createDefaultDenyAuthMiddleware,
} from './middleware/default-deny-auth-policy';
import { verifyThirdPartyDeviceRequest } from './third-party-api/device-signature-auth';
import { handleDeviceHeartbeat } from './device-heartbeat-handler';
import { createRemoteRequestMiddleware, RETIRED_SESSION_SYNC_PATHS } from './remote-access/worker-app';
import { authenticateRemotePrincipal } from './remote-access/principal-adapter';
import { resolveRemoteRouteInputs } from './remote-access/request-scope';
import { hasAuthorizedRemoteContext } from './remote-access/authorized-context';
import { enrolledComputerIdentity } from './computer-identity';
import {
  connectHostedRelay, hostedRelayAllowed, HOSTED_RELAY_PROTOCOL, type HostedRelayBindings,
} from './remote-access/hosted-relay-routing';
import { readAccountSession, type SessionAuthorityEnv } from '../services/session-authority';

interface Env extends PipelineEnv, MobileBillingEnv, DeploymentEnv, SessionAuthorityEnv, HostedRelayBindings {
  SITES_STATE?: DurableObjectNamespace;
  VM_RESTART_STATE?: DurableObjectNamespace;
  USER_OPENED_CHATS?: KVNamespace;
  USER_CHAT_STARS?: DurableObjectNamespace;
  USER_NOTIFICATION_EVENTS?: DurableObjectNamespace;
  TEAM_ACCESS_STATE?: DurableObjectNamespace;
  USER_REGISTRY: KVNamespace;
  USER_TUNNELS: KVNamespace;
  USER_SESSIONS: KVNamespace;
  REALTIME_SESSION_STATE?: DurableObjectNamespace;
  PUSH_DEVICES: KVNamespace;
  ASSETS?: Fetcher;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  AGLIT_ARTIFACTS?: R2Bucket;
  SUBDOMAIN_REGISTRY: KVNamespace;
  SUBSCRIPTION_REGISTRY: KVNamespace;
  MODEL_COMPANY_ALLOWLIST?: KVNamespace;
  MODEL_WORKER_BASE_URL?: string;
  MODEL_WORKER_RESOLVE_OVERRIDE?: string;
  MODEL_WORKER_CF_ACCESS_CLIENT_ID?: string;
  MODEL_WORKER_CF_ACCESS_CLIENT_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
  SESSION_HMAC_SECRET?: string;
  DEV_VITE_SERVER_URL?: string;
  DEV_REMOTE_ACCESS_ORIGIN?: string;
  DEV_REMOTE_ACCESS_DEVICE_ID?: string;
  DEMO_REQUESTS: KVNamespace;
  ENVIRONMENT: string;
  PUBLIC_API_HTTP_CONFIG?: unknown;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_GMAIL_SEND_FROM_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY?: string;
  GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL?: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_ZONE_ID?: string;
  CLOUDFLARE_TUNNEL_MANAGEMENT_API_TOKEN?: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_PRO_PRICE_ID: string;
  STRIPE_BUSINESS_PRICE_ID: string;
  STRIPE_WEBHOOK_SECRET: string;
  DOMAIN_NAME: string;
  REMOTE_CHAT_ANALYTICS?: AnalyticsEngineDataset;
  REMOTE_ACCESS_SERVER_PORT?: string;
  // APNs Push Notification secrets (APPLE_BUNDLE_ID is shared with Sign In)
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  APNS_USE_SANDBOX?: string;
  WEB_PUSH_VAPID_PUBLIC_KEY?: string;
  WEB_PUSH_VAPID_PRIVATE_KEY?: string;
  WEB_PUSH_VAPID_SUBJECT?: string;
  NOTIFICATION_CAPABILITIES: Fetcher;
  AGLIT_REVERSE_RELAY?: Fetcher;
}

// Create main Hono app
// Route authorization remains exact and deny-by-default, but the router must
// preserve equivalent trailing-slash requests long enough for an explicitly
// authorized mounted route to reach its handler.
const app = new Hono<{ Bindings: Env; Variables: RemoteAccessApiVariables }>({ strict: false });

// Device data channel: one browser socket, each message dispatched through this whole app
// (all middleware, authorization and the signed device hop) exactly like an HTTP request.
app.use('*', async (c, next) => {
  if (c.req.path !== DEVICE_CHANNEL_PATH) return next();
  const bindings = c.env;
  const env = unpackPublicApiHttpConfig(bindings);
  return openDeviceChannel(
    c.req.raw,
    origin => isAllowedCorsOrigin(origin, env) || (env.AGLIT_DEPLOYMENT_MODE === 'self-hosted' &&
      deploymentPolicy(env).clientOrigins.includes(origin)),
    request => Promise.resolve(app.fetch(request, bindings, c.executionCtx))
  );
});

app.use('*', async (c, next) => {
  c.env = unpackPublicApiHttpConfig(c.env);
  try {
    c.env = privateDevOriginEnv(c.req.raw, c.env);
    const policy = deploymentPolicy(c.env);
    if (policy.selfHosted || c.env.ENVIRONMENT === 'production') {
      const missing = validateDeploymentEnvironment(c.env);
      if (missing.length) return c.json({error:'installation_not_configured',missing},503);
    }
  } catch { return c.json({error:'invalid_installation_configuration'},503); }

  if (c.req.path === '/users/me/remote-pipeline-devices') {
    c.header('Cache-Control', 'private, no-store');
  }
  const diagnostic = c.env.ENVIRONMENT === 'staging'
    ? beginWebRtcSignalingDiagnostic(c.req.raw, c.req.path)
    : null;
  await next();
  if (!diagnostic || (c.res.status !== 401 && c.res.status !== 403)) return;
  const traceId = crypto.randomUUID();
  const status = c.res.status;
  const upstreamStatus = diagnostic.upstreamStatus ?? null;
  const source = upstreamStatus === status ? 'upstream' : 'public-api';
  console.log('[WebRTC signaling] Authorization refused ' + JSON.stringify({
    traceId, route: diagnostic.route, status, source, upstreamStatus,
    gatewayAuthorized: hasAuthorizedRemoteContext(c),
  }));
  ensureMutableResponse(c);
  c.res.headers.set('x-aglit-signaling-trace', traceId);
});

const pushNotificationManagementApp = createPushNotificationManagementWorker(
  createPushNotificationManagementWorkerDependencies()
);
const modelsApp = createModelsWorker(createAuthenticatedPublicApiWorkerDependencies());
const openedChatApp = createOpenedChatWorker(requireAuth);
const chatStarApp = createChatStarWorker({ requireAuth, authorizeDevices: authorizeChatStarDevices });
const userManagementRootRoutes = userManagementApp.routes;
const userManagementApiRoutes = [...userManagementApp.routes, ...userManagementApiOnlyApp.routes];

const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline' blob: https://accounts.google.com https://apis.google.com https://appleid.cdn-apple.com https://static.cloudflareinsights.com https://www.googletagmanager.com; connect-src 'self' blob: https://console.aglit.ai https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://appleid.apple.com https://cloudflareinsights.com https://www.google-analytics.com https://region1.google-analytics.com https://analytics.google.com https://region1.analytics.google.com https://stats.g.doubleclick.net https://www.googletagmanager.com https://*.aglit.ai https://*.trycloudflare.com wss://*.aglit.ai wss://*.trycloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https: aglit-ai: https://lh3.googleusercontent.com https://lh4.googleusercontent.com https://lh5.googleusercontent.com https://lh6.googleusercontent.com https://www.google-analytics.com; media-src 'self' data: blob: https: aglit-ai:; frame-src 'self' https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://accounts.google.com https://appleid.apple.com https://*.aglit.ai https://*.trycloudflare.com; object-src 'none'; upgrade-insecure-requests",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const ensureMutableResponse = (c: { res: Response }) => {
  try {
    c.res.headers.set('x-aglit-mutable-test', '1');
    c.res.headers.delete('x-aglit-mutable-test');
  } catch {
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers: new Headers(c.res.headers),
    });
  }
};

const fetchAssetFromBinding = (
  env: Pick<Env, 'ASSETS'>,
  request: Request
): Response | Promise<Response> | null => {
  if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
    return null;
  }
  return env.ASSETS.fetch(request as never) as unknown as Response | Promise<Response>;
};

// Phone JavaScript updates (packages/mobile-app/scripts/export-web-update.cjs). expo-updates
// requires its protocol header and absolute asset URLs; answer with this host's origin.
const MOBILE_UPDATE_MANIFEST_PATH = /^\/mobile-updates\/(?:ios|android)\/manifest\.json$/;
const mobileUpdateManifestResponse = async (env: Pick<Env, 'ASSETS'>, request: Request): Promise<Response> => {
  const asset = await fetchAssetFromBinding(env, new Request(request.url, { method: 'GET' }));
  if (!asset?.ok || !(asset.headers.get('content-type') ?? '').includes('json')) return metadataFreeNotFoundResponse();
  const manifest = (await asset.json()) as { launchAsset?: { url?: string }; assets?: Array<{ url?: string }> };
  const origin = new URL(request.url).origin;
  for (const entry of [manifest.launchAsset, ...(manifest.assets ?? [])]) {
    if (typeof entry?.url === 'string') entry.url = new URL(entry.url, origin).href;
  }
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(manifest), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-cache',
      'expo-protocol-version': '0',
      'expo-sfv-version': '0',
      'x-content-type-options': 'nosniff',
    },
  });
};

const API_NAMESPACE_PREFIXES = [
  '/api',
  '/auth',
  '/oauth',
  '/users',
  '/me',
  '/companies',
  '/session',
  '/workspace-branding',
  '/remote-access/api',
  '/remote-access/public/api',
  '/remote-access/user/api',
] as const;

const isApiNamespacePath = (pathname: string): boolean =>
  API_NAMESPACE_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`));

const isRemotePipelineDevicesCatalogRequest = (url: URL, method: string): boolean =>
  method === 'GET' && url.pathname === '/users/me/remote-pipeline-devices';

const isBrowserOAuthCallbackPageRequest = (request: Request, env: DeploymentEnv): boolean => {
  const url = new URL(request.url);
  if (
    (request.method !== 'GET' && request.method !== 'HEAD') ||
    url.pathname !== '/oauth/callback' ||
    !(isBrowserHostedAppHostname(url.hostname) || isConfiguredInstallationHostname(url.hostname,env))
  ) {
    return false;
  }

  return (
    request.headers.get('Sec-Fetch-Dest') === 'document' ||
    request.headers.get('Accept')?.includes('text/html') === true
  );
};

const metadataFreeNotFoundResponse = (): Response =>
  Response.json({ error: 'Not Found' }, { status: 404 });

const PARENT_PUBLIC_API_ROUTES = [
  // Metadata-free installation discovery and browser-bound first-factor bootstrap.
  buildRouteMatcher('GET', /^\/auth\/providers$/),
  buildRouteMatcher('GET', /^\/auth\/providers\/[a-z][a-z0-9-]{0,47}\/(?:start|callback)$/),
  // The code form for a sign-in started by an app; the handler requires the installation's own Origin.
  buildRouteMatcher('POST', /^\/auth\/providers\/[a-z][a-z0-9-]{0,47}\/start$/),
  buildRouteMatcher('POST', /^\/auth\/native\/(?:start|exchange|browser-session)$/),
  // Apple's signed first-factor form POST cannot require an existing account session.
  buildRouteMatcher('POST', /^\/auth\/apple\/callback$/),
  // Stripe authenticates this exact metadata-free callback with its raw-body HMAC.
  buildRouteMatcher('POST', /^\/api\/subscriptions\/webhook$/),
  // Exact metadata-free static document only, never a native/remote capability.
  buildRouteMatcher('GET', /^\/setup\/local-employee$/),
  buildRouteMatcher('HEAD', /^\/setup\/local-employee$/),
  ...USER_WORKER_PUBLIC_ROUTES,
  // Publisher-admitted installer bytes and public release information only.
  buildRouteMatcher('GET', /^\/api\/downloads\/customer\/mac$/),
  buildRouteMatcher('GET', /^\/api\/downloads\/customer\/mac\/factories\/[a-f0-9]{64}\.tvm$/),
  buildRouteMatcher('GET', /^\/api\/downloads\/customer\/mac\/versions\/v[0-9]+\.[0-9]+\.[0-9]+\/assets\/(?:customer-installer\.json|Aglit\.Customer-[0-9]+\.[0-9]+\.[0-9]+-mac-arm64\.dmg)$/),
  buildRouteMatcher('GET', /^\/api\/downloads\/customer\/windows$/),
  buildRouteMatcher('GET', /^\/api\/downloads\/customer\/windows\/versions\/v[0-9]+\.[0-9]+\.[0-9]+\/assets\/(?:customer-installer-windows\.json|Aglit\.Customer-[0-9]+\.[0-9]+\.[0-9]+-windows-x64\.exe)$/),
  // Session sync is a bootstrap endpoint: the handler validates the submitted
  // session ID and CSRF token before setting host-scoped cookies. Keep the
  // canonical mounted path explicit so exact route matching does not force a
  // header-only CSRF check before HTML form payloads can be validated.
  buildRouteMatcher('OPTIONS', /^\/auth\/session\/sync$/),
  buildRouteMatcher('POST', /^\/auth\/session\/sync$/),
  buildRouteMatcher('POST', /^\/api\/demo-requests$/),
  // Retired notification actions return only a metadata-free error. Encrypted
  // assets keep their isolated capability check in NOTIFICATION_CAPABILITIES.
  buildRouteMatcher('POST', /^\/remote-access\/api\/notification-actions$/),
  buildRouteMatcher('GET', /^\/remote-access\/api\/notification-assets\/[^/]+$/),
  buildRouteMatcher('HEAD', /^\/remote-access\/api\/notification-assets\/[^/]+$/),
];

const authenticateManagedDeviceApiRequest = async (
  c: Context<{ Bindings: Env; Variables: RemoteAccessApiVariables }>
): Promise<Response | boolean> => {
  const method = c.req.method.toUpperCase();
  const pathname = new URL(c.req.url).pathname;
  const isManagedNotificationMutation =
    method === 'POST' && ['/me/push/send', '/api/users/me/push/send',
      '/me/push/attention', '/api/users/me/push/attention'].includes(pathname);
  const isManagedNotificationDelivery =
    isManagedNotificationMutation ||
    (method === 'GET' &&
      (pathname === '/me/push/devices' || pathname === '/api/users/me/push/devices'));
  const isDeviceConnectorRegistration =
    method === 'POST' && pathname === '/api/subdomains/register-device';
  const isRelayRoute = method === 'GET' && pathname === '/api/devices/relay';
  const isHostedRelay = isRelayRoute && c.req.header('sec-websocket-protocol') === HOSTED_RELAY_PROTOCOL;
  const isDeviceRelay = isRelayRoute && (isHostedRelay || c.env.AGLIT_DEPLOYMENT_MODE === 'self-hosted');
  const isDeviceHeartbeat = method === 'POST' && pathname === '/api/devices/heartbeat';
  const isDeviceTransportHealth = (method === 'GET' || method === 'POST') && pathname === '/api/subdomains/device-health';
  const isManagedEmployeeEmailAccess =
    method === 'POST' && pathname === '/api/companies/email-access';
  const isManagedModelRequest =
    (method === 'GET' || method === 'POST') && pathname.startsWith('/api/models/');
  if (
    (!isDeviceRelay && !isDeviceConnectorRegistration &&
      !isDeviceHeartbeat &&
      !isDeviceTransportHealth &&
      !isManagedNotificationDelivery &&
      !isManagedModelRequest &&
      !isManagedEmployeeEmailAccess) ||
    !c.req.header('x-aglit-request-signature')?.trim()
  ) {
    return false;
  }

  // Authenticate model bytes once without a cloned stream or UTF-16 history.
  const modelBody =
    isManagedModelRequest && method !== 'GET' ? await readAuthenticatedModelBody(c.req.raw) : null;
  const rawBody =
    isManagedModelRequest || method === 'GET'
      ? ''
      : await c.req.raw.clone().text();
  if (!isManagedModelRequest) c.set('managedDeviceRawBody', rawBody);
  let expectedDeviceId: string | null = null;
  if (isDeviceConnectorRegistration) {
    try {
      const body = JSON.parse(rawBody) as { deviceTunnel?: { deviceId?: unknown } };
      expectedDeviceId =
        typeof body.deviceTunnel?.deviceId === 'string' && body.deviceTunnel.deviceId.trim()
          ? body.deviceTunnel.deviceId.trim()
          : null;
    } catch {
      expectedDeviceId = null;
    }
    if (!expectedDeviceId) {
      return c.json({ error: 'invalid_device_scope', message: 'Device scope is required.' }, 400);
    }
  }
  const deviceAuth = await verifyThirdPartyDeviceRequest({
    request: c.req.raw,
    bodySha256: createHash('sha256')
      .update(modelBody ? new Uint8Array(modelBody) : rawBody)
      .digest('hex'),
    expectedPath:
      isManagedNotificationDelivery || isManagedModelRequest
        ? `${pathname}${new URL(c.req.url).search}`
        : pathname,
    env: c.env,
  });
  if (!deviceAuth.ok) {
    return c.json(
      { error: deviceAuth.code, message: deviceAuth.message },
      deviceAuth.status as 401
    );
  }

  if (expectedDeviceId && deviceAuth.deviceId !== expectedDeviceId) {
    return c.json(
      { error: 'device_signature_mismatch', message: 'Signed device scope mismatch.' },
      403
    );
  }

  const signedNonce = c.req.header('x-aglit-request-nonce')?.trim() ?? '';
  if (isDeviceRelay) {
    if (isHostedRelay && !hostedRelayAllowed(c.env, deviceAuth.deviceId)) {
      return c.json({ error: 'relay_not_selected' }, 403);
    }
    if (!isHostedRelay && !c.env.AGLIT_REVERSE_RELAY) return c.json({error:'relay_unavailable'},503);
    const identity = await enrolledComputerIdentity(c.env,deviceAuth.deviceId,{requireEnabled:true});
    if (!identity || identity.publicKeyFingerprint !== deviceAuth.publicKeyFingerprint) return c.json({error:'device_not_enabled'},403);
    if (new URL(c.req.url).search || c.req.header('Origin')) return c.json({error:'invalid_relay_request'},400);
    // Shared connections claim their nonce atomically in the device's relay object.
    if (!isHostedRelay) {
      if (!c.env.AGLIT_ARTIFACTS) return c.json({error:'relay_replay_protection_unavailable'},503);
      const nonceKey=createHash('sha256').update(JSON.stringify([deviceAuth.deviceId,signedNonce])).digest('hex');
      const claimed=await c.env.AGLIT_ARTIFACTS.put(`device-relay/nonces/${nonceKey}`,'1',{onlyIf:{etagDoesNotMatch:'*'}});
      if(!claimed)return c.json({error:'device_signature_replayed'},409);
    }
  }

  if (isManagedModelRequest) {
    if (!c.env.AGLIT_ARTIFACTS) {
      return c.json({ error: 'model_replay_protection_unavailable' }, 503);
    }
    const nonceKey = createHash('sha256')
      .update(JSON.stringify([deviceAuth.deviceId, signedNonce]))
      .digest('hex');
    const claimed = await c.env.AGLIT_ARTIFACTS.put(`managed-model/nonces/${nonceKey}`, '1', {
      onlyIf: { etagDoesNotMatch: '*' },
    });
    if (!claimed) return c.json({ error: 'device_signature_replayed' }, 409);
  }

  c.set('managedDeviceAuth', deviceAuth);
  if (isManagedNotificationDelivery || isManagedModelRequest || isManagedEmployeeEmailAccess) {
    if (!deviceAuth.ownerUserId || !deviceAuth.ownerEmail) {
      return c.json(
        {
          error: 'managed_device_owner_missing',
          message: 'Managed device access requires a registered owner.',
        },
        403
      );
    }
    (c as Context).set('authenticatedUser', {
      id: deviceAuth.ownerUserId,
      userId: deviceAuth.ownerUserId,
      email: deviceAuth.ownerEmail,
      ...(isManagedModelRequest ? { deviceId: deviceAuth.deviceId } : {}),
      firstName: '',
      lastName: '',
    });
  }
  return true;
};

const requireApiAuth = createDefaultDenyAuthMiddleware(
  PARENT_PUBLIC_API_ROUTES,
  async (c, next) => {
    if (['/api/device-recovery/restarts','/api/device-recovery/poll','/api/device-recovery/result'].includes(new URL(c.req.url).pathname))
      return c.json({error:'Static VM recovery is retired. Set up the device and use its native Host controls.'},410);
    const hasManagedDeviceSignature =
      Boolean(c.req.header('x-aglit-device-id')?.trim()) &&
      Boolean(c.req.header('x-aglit-request-signature')?.trim());
    const managedDeviceAuth = await authenticateManagedDeviceApiRequest(c);
    if (managedDeviceAuth instanceof Response) {
      return managedDeviceAuth;
    }
    if (managedDeviceAuth) {
      return next();
    }
    // Agent-to-agent and other managed-device calls authenticate with the device
    // private key. Never ask those requests for a human HMAC session cookie.
    if (hasManagedDeviceSignature) {
      return c.json(
        {
          error: 'device_signature_unrecognized',
          message:
            'Device-signed requests authenticate with the managed device private key, not a user session cookie.',
        },
        401
      );
    }
    ensureUserManagementAuthServices(c as never);
    return requireAuth(c as never, next);
  }
);

// CORS configuration
const CORS_ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const CORS_ALLOW_HEADERS = Array.from(
  new Set([...REMOTE_ACCESS_CORS_ALLOWED_HEADERS, 'X-AGLIT-CSRF', 'stripe-signature'])
).join(', ');
const CORS_EXPOSE_HEADERS =
  'Content-Type, Set-Cookie, X-Aglit-Encrypted, X-Aglit-Server-Encryption-Key, X-Aglit-Proxied-Origin, X-Aglit-Device-Status, Retry-After';
const CORS_MAX_AGE = '86400';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEMO_REQUEST_NOTIFICATION_RECIPIENT = 'allen@aglit.ai';
const DEMO_REQUEST_NOTIFICATION_FROM = 'no-reply@aglit.ai';
const DEV_REMOTE_SURFACE_ROOT_ASSET_PATHS = new Set([
  '/favicon.png',
  '/logo-icon.png',
  '/aglit-splash-screen.mp4',
  '/startup-triangle-overlay-vertical.svg',
  '/startup-bootstrap.js',
  '/oauth-callback-bridge.js',
]);

const isLocalViteAssetPath = (pathname: string): boolean =>
  pathname.startsWith('/.cache/vite/') ||
  pathname.startsWith('/src/') ||
  pathname.startsWith('/shared/') ||
  pathname.startsWith('/@vite/') ||
  pathname === '/@react-refresh' ||
  pathname === '/@vite-plugin-checker-runtime' ||
  pathname.startsWith('/@fs/') ||
  pathname.startsWith('/node_modules/') ||
  pathname.startsWith('/models/') ||
  DEV_REMOTE_SURFACE_ROOT_ASSET_PATHS.has(pathname);

const isDevRemoteSurfaceApiPath = (pathname: string): boolean =>
  pathname.startsWith('/remote-access/api/');

const buildDevRemoteSurfaceProxyUrl = (url: URL, env: Env): URL | null => {
  if (isLocalViteAssetPath(url.pathname)) {
    try {
      const viteOrigin = new URL(env.DEV_VITE_SERVER_URL?.trim() || 'http://127.0.0.1:5174');
      if (!['http:', 'https:'].includes(viteOrigin.protocol) ||
          !isLoopbackHostname(viteOrigin.hostname) || viteOrigin.username || viteOrigin.password ||
          viteOrigin.pathname !== '/' || viteOrigin.search || viteOrigin.hash) return null;
      return new URL(`${url.pathname}${url.search}`, viteOrigin);
    } catch {
      return null;
    }
  }
  // Remote-access API requests must continue through applyRemoteAccessApiRoutes below.
  // That shared route layer authenticates the user, authorizes device/workspace scope,
  // and signs the upstream request. A direct dev-runtime shortcut here would bypass that
  // boundary and make the deny-by-default desktop runtime correctly reject the request.
  if (url.pathname.startsWith('/remote-access/api/')) {
    return null;
  }
  if (isDevRemoteSurfaceApiPath(url.pathname)) {
    const remoteAccessOrigin =
      env.DEV_REMOTE_ACCESS_ORIGIN?.trim() ||
      `http://127.0.0.1:${env.REMOTE_ACCESS_SERVER_PORT?.trim() || '49118'}`;
    const normalizedRemoteAccessOrigin = remoteAccessOrigin.replace(/\/+$/, '');
    return new URL(`${normalizedRemoteAccessOrigin}/remote-access/api${url.pathname}${url.search}`);
  }
  return null;
};

// Allowed CORS origins
const ALLOWED_ORIGINS = [
  // Production
  'https://console.aglit.ai',
  'https://app.aglit.ai',
  'https://aglit.ai',
  // Development
  ...getAllowedLocalAppOrigins(),
  ...getAllowedLocalDesktopOrigins(),
  ...getAllowedLocalPublicApiOrigins(),
  'http://localhost:8081',
  'http://localhost:49117',
];

const isAllowedCorsOrigin = (origin: string | undefined, env: Env): origin is string => {
  if (!origin || !isSameHostedEnvironmentOrigin(origin, env)) {
    return false;
  }
  if ([env.AGLIT_APP_ORIGIN, `https://console.${env.DOMAIN_NAME || 'aglit.ai'}`, `https://${env.DOMAIN_NAME || 'aglit.ai'}`, `https://teams.${env.DOMAIN_NAME || 'aglit.ai'}`, ...ALLOWED_ORIGINS].includes(origin)) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.trim().toLowerCase();
    return hostname === 'console.aglit.ai' || hostname.endsWith('.localhost');
  } catch {
    return false;
  }
};

app.use('*', localKvUsageMiddleware('public-api'));
app.use('*', requestKvMiddleware());

// The game receives no management or device routes, even on malformed input.
app.use('/auth/game/*', c => gameSignIn(c.req.raw, c.env));

// Site authentication precedes CORS, assets, remote fallbacks and all device tunnels.
app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  if (isSitesHostname(url.hostname)) {
    if (isStandaloneEmailLoginRequest(url, c.req.method)) {
      await next();
      c.res = normalizeSitesLoginCookies(c.res);
      return;
    }
    const response = await handlePrivateSites(c as Context);
    if (response) return response;
    return c.json({ error: 'Not found' }, 404);
  }
  return next();
});

// These exact schema-owned endpoints expose only retirement, before credential
// lookups or remote forwarding. Every other route retains its existing boundary.
app.use('*', async (c, next) => isRetiredCloudPipelineRequest(c.req.raw)
  ? retiredCloudPipelineResponse() : next());

// Custom CORS middleware
app.use('*', async (c, next) => {
  const origin = c.req.header('Origin');
  // This public catalog is needed before a client has selected an account
  // server. It contains no credentials or account data. Other auth/API routes
  // retain the exact-origin credentialed policy below.
  const publicDiscovery = (c.req.path === '/auth/providers' || c.req.path === '/auth/providers/') &&
    (c.req.method === 'GET' || c.req.method === 'OPTIONS');
  if (publicDiscovery) {
    if (c.req.method === 'OPTIONS') return new Response(null, {status: 204, headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': CORS_MAX_AGE,
    }});
    await next();
    ensureMutableResponse(c);
    c.res.headers.set('Access-Control-Allow-Origin', '*');
    c.res.headers.delete('Access-Control-Allow-Credentials');
    return;
  }
  const isAllowed = isAllowedCorsOrigin(origin, c.env)||Boolean(origin&&c.env.AGLIT_DEPLOYMENT_MODE==='self-hosted'&&deploymentPolicy(c.env).clientOrigins.includes(origin));

  // Handle preflight
  if (c.req.method === 'OPTIONS' && !RETIRED_SESSION_SYNC_PATHS.some(path =>
    c.req.path === path || c.req.path.startsWith(`${path}/`))) {
    if (origin && isAllowed) {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
          'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Max-Age': CORS_MAX_AGE,
        },
      });
    }
    return new Response(null, { status: 204 });
  }

  await next();

  // Upgrade responses retain the Durable Object socket and immutable headers.
  if(c.res.status===101)return;
  // Add CORS headers to response
  if (origin && isAllowed) {
    ensureMutableResponse(c);
    c.res.headers.set('Access-Control-Allow-Origin', origin);
    c.res.headers.set('Access-Control-Allow-Credentials', 'true');
    c.res.headers.set('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
    c.res.headers.set('Vary', 'Origin');
  }
});

// Registered before the authentication boundaries so their denials carry the same headers.
app.use('*', async (c, next) => {
  await next();
  if(c.res.status===101)return;
  // Local Dev passes Vite pages and assets through unchanged.
  if (c.env.ENVIRONMENT === 'development' && (c.req.method === 'GET' || c.req.method === 'HEAD') &&
      buildDevRemoteSurfaceProxyUrl(new URL(c.req.url), c.env)) return;
  ensureMutableResponse(c);
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => {
    if (!c.res.headers.has(key)) {
      c.res.headers.set(key, value);
    }
  });
});

app.use(
  '*',
  createRequestObservabilityMiddleware({
    source: 'public-api-worker',
    logPrefix: '[PublicAPI]',
  })
);

// The same request-bound remote boundary is installed in parent and standalone.
for (const path of RETIRED_SESSION_SYNC_PATHS) {
  app.use(path, async c => {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'session_sync_route_retired' }, 410);
  });
  app.use(`${path}/*`, async c => {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'session_sync_route_retired' }, 410);
  });
}
// This device-to-account lookup authenticates the exact signed body and the
// original worker proof. It must never be forwarded back to the chat device.
app.post('/remote-access/api/chats/:sessionId/squad-participants', async c => {
  const squads = teamExtension()?.squads;
  if (!squads) return teamFeaturesUnavailable();
  try {
    return await squads.rosterRequest(c.req.raw, c.env);
  } catch {
    return c.json({ error: 'squad_roster_unavailable' }, 503);
  }
});

app.use('*', createRemoteRequestMiddleware());

// Consolidated pre-dispatch boundary. Scoped/API requests initialize the same
// auth services and execute the same deny-by-default policy as user routes
// before any dev proxy, mounted worker, tunnel, bootstrap, or asset fallback.
app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  const pipelineRedirect=pipelinePageRedirect(url,c.req.method);
  if(pipelineRedirect){c.header('Cache-Control','private, no-store');return c.redirect(pipelineRedirect,308);}
  // The existing schema-owned email bootstrap is shared by standalone sites.
  // No other auth, user or management routes become public on these hosts.
  if(isStandaloneEmailLoginRequest(url,c.req.method)){
    c.header('Cache-Control','private, no-store');
    if(c.req.header('Origin')!==url.origin)return c.json({error:'Same-origin sign-in required'},403);
    const body=await c.req.json().catch(()=>null) as Record<string,unknown>|null;
    const keys=url.pathname.endsWith('/verify-code')?['email','code',...(body?.computerId === undefined ? [] : ['computerId']),...(body?.signupDeclaration === undefined ? [] : ['signupDeclaration'])]:['email'];
    if(!body||Array.isArray(body)||Object.keys(body).length!==keys.length||keys.some(key=>typeof body[key]!=='string')||Object.keys(body).some(key=>!keys.includes(key)))return c.json({error:'Invalid sign-in inputs'},400);
    return next();
  }
  if (isTeamManagementRequest(url, c.req.path)) {
    c.header('Cache-Control', 'private, no-store');
    ensureUserManagementAuthServices(c as never);
    const result = await requireAuth(c as never, async () => {
      const denial = authorizeTeamManagementActor(c as Context);
      if (denial) { c.res = denial; return; }
      await next();
    });
    return result;
  }
  if (isPipelineRequest(url,c.req.path)) {
    if (url.hostname === 'pipelines.aglit.ai' &&
        (isRemotePipelineDevicesCatalogRequest(url, c.req.method) ||
         /^\/remote-access\/api\/(?:pipelines(?:\/|$)|auth$)/.test(url.pathname) ||
         url.pathname === '/remote-access/api/assets/read' && c.req.method === 'POST')) return next();
    if (!(url.pathname==='/api/pipeline/runner/connection' && c.req.header('Upgrade')?.toLowerCase()==='websocket')) c.header('Cache-Control', 'private, no-store');
    if (url.pathname === '/pipeline/login' && c.req.method === 'GET') return next();
    // Reuse the existing homepage session handoff; it validates source origin,
    // persisted session and CSRF before setting host-only cookies. Data stays operator-only.
    if (url.hostname === 'pipelines.aglit.ai' && c.req.path === '/auth/session/sync' && c.req.method === 'POST') return next();
    ensureUserManagementAuthServices(c as never);
    const result = await requireAuth(c as never, async () => {
      const viewerPage = isPipelinePageRequest(url) || c.req.path === '/pipeline' ||
        c.req.path === '/pipeline/remote-client.js';
      const denial = viewerPage ? undefined : authorizePipelineActor(c as Context);
      if (denial) { c.res=denial; return; }
      await next();
    });
    if (result instanceof Response && result.status === 401 && isPipelinePageRequest(url) && c.req.method === 'GET') return renderStandaloneSignIn(c,'Pipelines',canonicalPipelinePagePath(url.pathname)??'/');
    return result;
  }

  if (hasAuthorizedRemoteContext(c) || isBrowserOAuthCallbackPageRequest(c.req.raw,c.env) || !isApiNamespacePath(c.req.path)) return next();
  return requireApiAuth(c as never, next);
});

app.use('*', async (c, next) => {
  const env = c.env;
  if (env.ENVIRONMENT !== 'development') {
    return next();
  }
  const url = new URL(c.req.url);
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    return next();
  }
  const proxyUrl = buildDevRemoteSurfaceProxyUrl(url, env);
  if (!proxyUrl) {
    return next();
  }
  if (isLocalViteAssetPath(url.pathname)) {
    ensureUserManagementAuthServices(c as never);
    let inputs;
    try {
      inputs = resolveRemoteRouteInputs(c.req.raw);
    } catch {
      return c.json({ error: 'Invalid request scope' }, 400);
    }
    const principal = await authenticateRemotePrincipal(c, inputs);
    if (principal instanceof Response) return principal;
    if (principal.kind !== 'human' || principal.mechanism === 'impersonation') {
      return c.json({ error: 'Human authentication required' }, 403);
    }
    const devDeviceId = env.DEV_REMOTE_ACCESS_DEVICE_ID?.trim();
    if (!devDeviceId) return c.json({ error: 'Vite asset not found' }, 404);
    try {
      const identity = await enrolledComputerIdentity(env, devDeviceId, { requireEnabled: true });
      if (!identity || identity.ownerUserId !== (principal.user.registeredUserId || principal.user.id)) {
        return c.json({ error: 'Device access denied' }, 403);
      }
    } catch {
      return c.json({ error: 'Device authorization unavailable' }, 503);
    }
  }
  const headers = new Headers(c.req.raw.headers);
  headers.delete('host');
  headers.delete('Host');
  const method = c.req.raw.method.toUpperCase();
  const body = method === 'GET' || method === 'HEAD' ? undefined : c.req.raw.body;
  return fetch(
    new Request(proxyUrl.toString(), {
      method,
      headers,
      body,
      ...(body ? ({ duplex: 'half' } as const) : {}),
      redirect: 'manual',
    })
  );
});

// Keep the public URL and cookie/auth origin stable for the encrypted
// OS-notification asset capability route.
// Native notification actions cannot send private replies through the relay.
// Open the app and use its verified encrypted remote channel instead.
app.all('/remote-access/api/notification-actions', c => {
  c.header('Cache-Control', 'no-store');
  return c.json({ error: 'encrypted_channel_required' }, 410);
});
app.all('/remote-access/api/notification-assets/*', async c => {
  const assetId = c.req.path.split('/').pop();
  const token = c.req.query('token');
  if (assetId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(assetId)) {
    let stored: string | null = null;
    try {
      stored = await c.env.PUSH_DEVICES.get(`${PUSH_ENCRYPTED_ASSET_PREFIX}${assetId}`);
    } catch (error) {
      console.warn('[Push] Encrypted image lookup failed; using desktop fallback:', error);
    }
    if (stored) {
      const entry = JSON.parse(stored) as { tokenHash?: string; blob?: unknown };
      if (!token || entry.tokenHash !== (await hashPushEncryptedAssetToken(token)) || !entry.blob) {
        return c.json({ error: 'Not Found' }, 404);
      }
      c.header('Cache-Control', 'private, no-store');
      c.header('X-Aglit-Encrypted-Blob', '1');
      if (c.req.method === 'HEAD') return c.body(null, 200);
      return c.json(entry.blob);
    }
  }
  // Older notifications still use the desktop capability service.
  return c.env.NOTIFICATION_CAPABILITIES.fetch(c.req.raw);
});

// Management pages have already passed their consolidated human boundary. Finish
// their hostnames before Console root handling or release-route dispatch.
app.route('/', teamManagementApp);
app.route('/', pipelineApp);
app.use('*', async (c,next) => {
  const url = new URL(c.req.url);
  if (url.hostname === 'pipelines.aglit.ai' &&
      (isRemotePipelineDevicesCatalogRequest(url, c.req.method) ||
       /^\/remote-access\/api\/(?:pipelines(?:\/|$)|auth$)/.test(c.req.path) ||
       c.req.path === '/remote-access/api/assets/read' && c.req.method === 'POST')) return next();
  if (url.hostname === 'pipelines.aglit.ai' && !isStandaloneEmailLoginRequest(url,c.req.method) && !(c.req.path === '/auth/session/sync' && c.req.method === 'POST')) return c.json({error:'Not found'},404);
  return next();
});

applyRemoteAccessApiRoutes(app);

// Register before the service apps so their authentication cannot shadow health checks.
app.get('/health', async c => {
  const environment = c.env.ENVIRONMENT;
  if (environment === 'development' || environment === 'staging') {
    c.header('Cache-Control', 'no-store');
    // The process supervisor uses liveness so a storage outage does not restart a live Worker.
    if (c.req.query('probe') !== 'liveness') {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const sessionStoreReady = c.env.USER_SESSIONS.get('__aglit_readiness__');
        const authority = environment === 'development' ? c.env.SESSION_AUTHORITY : undefined;
        await Promise.race([
          // Impossible session keys verify both Dev auth stores without touching account data.
          authority ? Promise.all([sessionStoreReady, readAccountSession(authority, '__aglit_readiness__')])
            : sessionStoreReady,
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(() => reject(new Error('Session store readiness timed out')), 2_000);
          }),
        ]);
      } catch {
        c.header('Retry-After', '2');
        return c.json({
          status: 'unavailable',
          environment,
          timestamp: new Date().toISOString(),
        }, 503);
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  return c.json({
    status: 'healthy',
    environment,
    timestamp: new Date().toISOString(),
  });
});

const fetchRemoteAccessAsset = (
  env: Pick<Env, 'ASSETS'>,
  request: Request,
  assetPath?: string
): Response | Promise<Response> | null => {
  if (!assetPath) {
    return fetchAssetFromBinding(env, request);
  }
  const assetUrl = new URL(request.url);
  assetUrl.pathname = assetPath;
  assetUrl.search = '';
  return fetchAssetFromBinding(env, new Request(assetUrl.toString(), request));
};

const serveRemoteDeviceSurfaceAsset = (
  c: {
    env: Env;
    req: { raw: Request };
  },
  assetPath?: string
): Response | Promise<Response> => {
  const assetResponse = fetchRemoteAccessAsset(c.env, c.req.raw, assetPath);
  if (assetResponse) {
    return assetResponse;
  }
  return new Response('Remote access assets are unavailable.', { status: 503 });
};

// Finish before mounted user/remote wildcard auth or runtime bootstrap. The
// document contains static shared UI only; it never resolves a device or user.
app.get('/setup/local-employee', async c => {
  c.header('Cache-Control', 'no-store');
  return c.html(await loadStaticChatTemplate(c.env));
});
app.on('HEAD','/setup/local-employee', c => {
  c.header('Cache-Control','no-store');
  return serveRemoteDeviceSurfaceAsset(c,'/');
});
app.route('/', invitationPublicSurfaces);

// Phone JavaScript updates are public files that a signed-out phone fetches. Answer them
// here: further down, the mounted account routes' session check turns the request into a 401
// before the not-found handler could serve it.
app.on(['GET', 'HEAD'], '/mobile-updates/*', async c => {
  if (MOBILE_UPDATE_MANIFEST_PATH.test(c.req.path)) return mobileUpdateManifestResponse(c.env, c.req.raw);
  const asset = await fetchAssetFromBinding(c.env, c.req.raw);
  // Never answer a missing update file with a page.
  if (!asset?.ok || (asset.headers.get('content-type') ?? '').includes('text/html')) return metadataFreeNotFoundResponse();
  return asset;
});

// Browser fallback is the same public, metadata-free icon as the declared PNG.
app.on(['GET', 'HEAD'], ['/favicon.ico', '/apple-touch-icon.png', '/remote-access/favicon.ico'], c => c.redirect('/favicon.png', 302));
app.get('/favicon.png', c => serveRemoteDeviceSurfaceAsset(c));
app.on('HEAD', '/favicon.png', c => serveRemoteDeviceSurfaceAsset(c));
// OAuth providers return the browser to this SPA route before an Aglit session
// exists. Serve only document navigations here; every other /oauth request stays
// behind the consolidated API authentication boundary.
app.on(['GET', 'HEAD'], '/oauth/callback', async c => {
  if (c.req.method === 'GET') {
    const native = await handleBuiltinNativeCallback(c.req.raw, c.env, 'google',
      async (request, context) => userManagementApp.fetch(request, {...c.env, __aglitNativeBuiltin: context}, c.executionCtx));
    if (native) return native;
  }
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  try {
    const target = desktopOAuthCallbackTarget(c.req.url);
    if (target) return c.redirect(target, 302);
  } catch {
    return c.text('Invalid desktop sign-in callback', 400);
  }
  return c.html(await loadStaticChatTemplate(c.env));
});
app.post('/api/demo-requests', handleDemoRequest);
// Recovery is executed by the consolidated signed boundary; handlers fail closed
// if that boundary ever stops recognizing the route.
app.post('/api/device-recovery/restarts', c => c.json({ error: 'Device signature required' }, 401));
app.post('/api/device-recovery/poll', c => c.json({ error: 'Device signature required' }, 401));
app.post('/api/device-recovery/result', c => c.json({ error: 'Device signature required' }, 401));

// Mount service-specific workers with their path prefixes.
// userManagementApp also owns top-level routes like /auth/email/* and /me/*.
app.post('/api/devices/heartbeat', handleDeviceHeartbeat);
app.get('/api/devices/relay', async c => {
  if (c.req.header('sec-websocket-protocol') === HOSTED_RELAY_PROTOCOL) {
    const proof = c.get('managedDeviceAuth');
    if (!proof?.ok || !proof.publicKeyFingerprint || !proof.ownerUserId) return c.json({ error: 'device_signature_required' }, 401);
    if (!hostedRelayAllowed(c.env, proof.deviceId)) return c.json({ error: 'relay_not_selected' }, 403);
    if (!c.env.AGLIT_HOSTED_RELAY) return c.json({ error: 'relay_unavailable' }, 503);
    return connectHostedRelay(c.env, proof.deviceId, proof.ownerUserId, proof.publicKeyFingerprint,
      c.req.header('x-aglit-request-nonce') ?? '', c.req.header('Upgrade')?.toLowerCase() === 'websocket',
      c.req.header('x-aglit-relay-window'));
  }
  if(c.env.AGLIT_DEPLOYMENT_MODE!=='self-hosted'||!c.env.AGLIT_REVERSE_RELAY)return c.json({error:'relay_unavailable'},503);
  const proof=c.get('managedDeviceAuth');
  if(!proof?.ok)return c.json({error:'device_signature_required'},401);
  if(c.req.header('Upgrade')?.toLowerCase()!=='websocket'||c.req.header('sec-websocket-protocol')!=='aglit-relay-v1')return c.json({error:'relay_upgrade_required'},426);
  return c.env.AGLIT_REVERSE_RELAY.fetch(new Request('https://relay-connect.internal/connect',{
    headers:{Upgrade:'websocket','x-aglit-relay-device-id':proof.deviceId,'x-aglit-relay-fingerprint':proof.publicKeyFingerprint!},
  }));
});

// First-factor callbacks must terminate before the mounted user worker's
// wildcard session middleware. The callback retains state and identity checks.
// Apple Sign In callback handler
// Apple uses response_mode=form_post, so this receives a POST with form data
// We need to redirect the user back to the appropriate client with the tokens
app.post('/auth/apple/callback', async c => {
  const native = await handleBuiltinNativeCallback(c.req.raw, c.env, 'apple',
    async (request, context) => userManagementApp.fetch(request, {...c.env, __aglitNativeBuiltin: context}, c.executionCtx));
  if (native) return native;
  try {
    const formData = await c.req.formData();

    // Apple sends these fields:
    // - id_token: JWT identity token (always present)
    // - code: Authorization code (if requested)
    // - state: The state we sent (for CSRF protection)
    // - user: JSON string with name info (only on first sign-in!)
    const idToken = formData.get('id_token') as string | null;
    const code = formData.get('code') as string | null;
    const state = formData.get('state') as string | null;
    const userJson = formData.get('user') as string | null;

    // Error handling - Apple may send error fields
    const error = formData.get('error') as string | null;
    if (error) {
      const errorDescription = formData.get('error_description') as string | null;
      console.error('Apple Sign In error:', error, errorDescription);

      // Check if this was a desktop flow
      if (state && state.includes('::desktop::')) {
        return c.redirect(
          `aglit-ai://oauth/apple/callback?apple_error=${encodeURIComponent(error)}`
        );
      }
      return c.redirect(`${getAppBaseUrl(c.env)}?apple_error=${encodeURIComponent(error)}`);
    }

    if (!idToken) {
      console.error('Apple Sign In callback missing id_token');
      if (state && state.includes('::desktop::')) {
        return c.redirect('aglit-ai://oauth/apple/callback?apple_error=missing_token');
      }
      return c.redirect(`${getAppBaseUrl(c.env)}?apple_error=missing_token`);
    }

    // Parse user data if provided (only on first sign-in)
    let firstName: string | undefined;
    let lastName: string | undefined;
    if (userJson) {
      try {
        const userData = JSON.parse(userJson) as {
          name?: { firstName?: string; lastName?: string };
        };
        firstName = userData.name?.firstName;
        lastName = userData.name?.lastName;
      } catch (e) {
        console.warn('Failed to parse Apple user data:', e);
      }
    }

    // Build redirect URL with tokens
    const redirectParams = new URLSearchParams({
      apple_id_token: idToken,
      ...(code && { apple_code: code }),
      ...(state && { state }),
      ...(firstName && { apple_first_name: firstName }),
      ...(lastName && { apple_last_name: lastName }),
    });

    // Check if this is a desktop app flow (state contains "desktop" identifier)
    // Desktop flows redirect to aglit-ai:// deep link scheme
    if (state && state.includes('::desktop::')) {
      console.log('🍎 [Apple OAuth] Desktop flow detected, redirecting to aglit-ai:// scheme');
      return c.redirect(`aglit-ai://oauth/apple/callback?${redirectParams.toString()}`);
    }

    // Web app flow - redirect to the SPA
    // IMPORTANT: Redirect to root path (/), NOT /auth/apple/callback
    // The /auth/apple/callback route is handled by this Worker (for Apple's POST)
    // so we need to redirect to a path served by Cloudflare Pages (the SPA)
    const forwardedHost =
      c.req.header('x-forwarded-host') ||
      c.req.header('x-original-host') ||
      c.req.header('host') ||
      '';
    const callbackHostname = forwardedHost.split(':')[0]?.trim().toLowerCase() || '';
    const origin = c.req.header('Origin') || c.req.header('Referer') || '';
    let originHostname = '';
    try {
      originHostname = origin ? new URL(origin).hostname.trim().toLowerCase() : '';
    } catch {
      originHostname = '';
    }
    const isLocalDev = isLocalDevHostname(callbackHostname) || isLocalDevHostname(originHostname);
    const redirectBase = isConfiguredInstallationHostname(callbackHostname, c.env)
      ? getAppBaseUrl(c.env) : isLocalDev ? getLocalAppPublicOrigin() : getAppBaseUrl(c.env);

    return c.redirect(`${redirectBase}/?${redirectParams.toString()}`);
  } catch (error) {
    console.error('Apple Sign In callback error:', error);
    return c.redirect(`${getAppBaseUrl(c.env)}?apple_error=callback_failed`);
  }
});

app.route('/api/subdomains', publicSubdomainManagementApp);
// Public installer handlers must finish before the mounted user worker's
// wildcard authentication. The consolidated boundary still admits only the
// exact GET download exceptions; private and malformed routes stay protected.
app.route('/', createPublicCustomerDownloadWorker());
// Subscription callbacks verify Stripe signatures before the human-only catch-all.
const accountAuthApp = createAccountAuthRoutes();
app.route('/auth/providers', accountAuthApp);
const nativeAccountAuthApp=createNativeAccountAuthRoutes();
app.route('/auth/native',nativeAccountAuthApp);
app.route('/api/subscriptions', subscriptionManagementApp);
app.route('/', userManagementApp);
app.route('/', pushNotificationManagementApp);
app.route('/api/users', userManagementApp);
app.route('/api/users', userManagementApiOnlyApp);
app.route('/api/users', pushNotificationManagementApp);
app.route('/api/users', chatStarApp);
app.route('/api/users', openedChatApp);
app.route('/api/companies', companyManagementApp);
app.route('/api/push', pushNotificationApp);
app.route('/api/models', modelsApp);

validatePublicApiRouteSpecCoverage({
  topLevelRouteKeys: [
    ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.topLevelRouteKeys,
    ...accountAuthApp.routes.filter(route=>route.method!=='ALL').map(route=>`${route.method.toUpperCase()} /auth/providers${route.path==='/'?'':route.path}`),
    ...nativeAccountAuthApp.routes.filter(route=>route.method!=='ALL').map(route=>`${route.method.toUpperCase()} /auth/native${route.path==='/'?'':route.path}`),
    // Host-scoped routes terminate in the consolidated sites middleware above.
    'GET /login', 'GET /_sites/auth/start', 'GET /_sites/auth/callback',
    'POST /_sites/logout', 'GET /_sites/context',
    'GET /_sites/bootstrap', 'GET /_sites/bootstrap.js', 'GET /_sites/worker.js',
    ...teamManagementApp.routes.filter(route => route.method !== 'ALL').map(route => `${route.method.toUpperCase()} ${route.path}`),
    ...pipelineApp.routes.filter(route => route.method !== 'ALL').map(route => `${route.method.toUpperCase()} ${route.path}`),
  ],
  serviceConfigs: [
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[0],
      routes: [
        ...userManagementRootRoutes,
        ...pushNotificationManagementApp.routes,
      ],
    },
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[1],
      routes: [
        ...chatStarApp.routes,
        ...openedChatApp.routes,
        ...userManagementApiRoutes,
        ...pushNotificationManagementApp.routes,
      ],
    },
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[2],
      routes: companyManagementApp.routes,
    },
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[3],
      routes: subscriptionManagementApp.routes,
    },
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[4],
      routes: modelsApp.routes,
    },
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[5],
      routes: publicSubdomainManagementApp.routes,
    },
  ],
});

type DemoRequestRecord = {
  email: string;
  firstRequestedAt: string;
  lastRequestedAt: string;
  requestCount: number;
  source: string;
  requestType: 'whitelist' | 'demo';
};

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const sanitizeHeaderValue = (value: string): string =>
  value.replace(/\r/g, ' ').replace(/\n/g, ' ').trim();

const buildMimeMessage = (payload: {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}): string => {
  const boundary = `aglit_demo_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const headers = [
    `From: ${sanitizeHeaderValue(payload.from)}`,
    `To: ${sanitizeHeaderValue(payload.to)}`,
    `Subject: ${sanitizeHeaderValue(payload.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
  ];

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    payload.text,
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    payload.html,
    `--${boundary}--`,
    '',
  ];

  return [...headers, ...parts].join('\r\n');
};

const sendDemoRequestNotificationEmail = async (env: Env, record: DemoRequestRecord) => {
  if (!hasGmailSendCredentials(env)) {
    if (env.ENVIRONMENT !== 'test') {
      console.warn(
        '[PublicApi] Skipping demo request notification email: Gmail sending is not configured.'
      );
    }
    if (record.requestType === 'demo') throw new Error('Demo notifications are unavailable');
    return;
  }

  const requestLabel = record.requestType === 'demo' ? 'Demo request' : 'Whitelist request';
  const fields: Array<[string, string]> = [
    ['Type', requestLabel],
    ['Email', record.email],
    ['Source', record.source],
    ['Request count', String(record.requestCount)],
    ['Requested at', record.lastRequestedAt],
  ];
  const text = fields.map(([label, value]) => `${label}: ${value}`).join('\n');
  const htmlRows = fields
    .map(
      ([label, value]) =>
        `<tr><th align="left" style="padding:6px 12px 6px 0;vertical-align:top;">${escapeHtml(
          label
        )}</th><td style="padding:6px 0;white-space:pre-wrap;">${escapeHtml(value)}</td></tr>`
    )
    .join('');

  const raw = buildMimeMessage({
    from: getGmailSendFromEmail(env, DEMO_REQUEST_NOTIFICATION_FROM),
    to: DEMO_REQUEST_NOTIFICATION_RECIPIENT,
    subject: `Aglit ${requestLabel}: ${record.email}`,
    text,
    html: `<table>${htmlRows}</table>`,
  });

  await sendGmailRawMessage(env, raw);
};

const DEMO_REQUESTS_PER_ADDRESS = 5;
const DEMO_REQUEST_WINDOW_SECONDS = 60 * 60;
// The team is emailed each request; the stored copy only merges repeats.
const DEMO_REQUEST_RECORD_TTL_SECONDS = 90 * 24 * 60 * 60;

/** Each request emails the team, so one address may send only a few an hour. */
async function demoRequestLimitExceeded(c: any): Promise<boolean> {
  // Without the edge header, trust only the entry the installation's own proxy appended last.
  const address = c.req.header('cf-connecting-ip')?.trim() ||
    c.req.header('x-forwarded-for')?.split(',').pop()?.trim() || 'unknown';
  const addressHash = createHash('sha256').update(address).digest('hex').slice(0, 32);
  const window = Math.floor(Date.now() / (DEMO_REQUEST_WINDOW_SECONDS * 1000));
  const key = `demo-request-rate:${addressHash}:${window}`;
  const count = (Number.parseInt((await c.env.DEMO_REQUESTS.get(key)) ?? '0', 10) || 0) + 1;
  if (count > DEMO_REQUESTS_PER_ADDRESS) {
    console.warn('[PublicApi] Demo request refused', { reason: 'address_limit', status: 429, addressHash });
    return true;
  }
  await c.env.DEMO_REQUESTS.put(key, String(count), { expirationTtl: DEMO_REQUEST_WINDOW_SECONDS * 2 });
  return false;
}

async function handleDemoRequest(c: any) {
  let payload: { email?: unknown; requestType?: unknown } | null = null;
  try {
    const input = await c.req.json();
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(key => !['email', 'requestType'].includes(key)) ||
        (input.requestType !== undefined && input.requestType !== 'whitelist' && input.requestType !== 'demo')) {
      return c.json({ error: 'Bad Request', message: 'Expected a demo or Console access request.' }, 400);
    }
    payload = input;
  } catch {
    return c.json(
      {
        error: 'Bad Request',
        message: 'Request body must be valid JSON.',
      },
      400
    );
  }

  const normalizedEmail = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!EMAIL_PATTERN.test(normalizedEmail)) {
    return c.json(
      {
        error: 'Bad Request',
        message: 'A valid email address is required.',
      },
      400
    );
  }
  const requestType = payload?.requestType === 'demo' ? 'demo' : 'whitelist';
  if (await demoRequestLimitExceeded(c)) {
    c.header('Retry-After', String(DEMO_REQUEST_WINDOW_SECONDS));
    return c.json({ error: 'Too Many Requests', message: 'Too many requests. Please try again in an hour.' }, 429);
  }

  const requestTimestamp = new Date().toISOString();
  const key = `demo-request:${requestType}:${normalizedEmail}`;
  const existing = await c.env.DEMO_REQUESTS.get(key, 'json');
  const existingRecord = (
    existing && typeof existing === 'object' ? existing : null
  ) as Partial<DemoRequestRecord> | null;
  const source = c.req.header('Origin') ?? 'unknown';

  const record: DemoRequestRecord = {
    email: normalizedEmail,
    firstRequestedAt:
      typeof existingRecord?.firstRequestedAt === 'string'
        ? existingRecord.firstRequestedAt
        : requestTimestamp,
    lastRequestedAt: requestTimestamp,
    requestCount:
      typeof existingRecord?.requestCount === 'number' &&
      Number.isFinite(existingRecord.requestCount)
        ? Math.max(1, existingRecord.requestCount + 1)
        : 1,
    source,
    requestType,
  };

  await c.env.DEMO_REQUESTS.put(key, JSON.stringify(record), { expirationTtl: DEMO_REQUEST_RECORD_TTL_SECONDS });
  try {
    await sendDemoRequestNotificationEmail(c.env, record);
  } catch {
    console.error('[PublicApi] Failed to send request notification email.');
    if (requestType === 'demo') {
      return c.json({ error: 'Service Unavailable', message: 'Unable to notify the demo team.' }, 503);
    }
  }

  return c.json(
    {
      ok: true,
      email: normalizedEmail,
      requestedAt: requestTimestamp,
      requestType,
    },
    201
  );
}

// 404 handler
app.notFound(c => {
  if (isApiNamespacePath(c.req.path)) {
    return metadataFreeNotFoundResponse();
  }
  if (
    (c.req.method === 'GET' || c.req.method === 'HEAD') &&
    (isBrowserHostedAppHostname(new URL(c.req.url).hostname) || isConfiguredInstallationHostname(new URL(c.req.url).hostname,c.env) ||
      (c.env.ENVIRONMENT === 'development' && isLocalDevHostname(new URL(c.req.url).hostname))) &&
    (c.req.header('accept') ?? '').includes('text/html')
  ) {
    const entryUrl = new URL(c.req.url);
    entryUrl.pathname = '/';
    entryUrl.search = '';
    return app.fetch(new Request(entryUrl, c.req.raw), c.env);
  }
  if (
    (c.req.method === 'GET' || c.req.method === 'HEAD') &&
    c.env.ASSETS &&
    typeof c.env.ASSETS.fetch === 'function'
  ) {
    if (MOBILE_UPDATE_MANIFEST_PATH.test(c.req.path)) return mobileUpdateManifestResponse(c.env, c.req.raw);
    return fetchAssetFromBinding(c.env, c.req.raw) as Response | Promise<Response>;
  }
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => c.header(key, value));
  return metadataFreeNotFoundResponse();
});

// Global error handler
app.onError((err, c) => {
  if (err instanceof RemoteAuthenticationUnavailableError) {
    const response = remoteAuthenticationUnavailableResponse();
    Object.entries(SECURITY_HEADERS).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  }
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => c.header(key, value));
  // A body that fails to parse is the caller's fault, not a server fault.
  if (err instanceof SyntaxError && c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    console.warn('[PublicApi] Request refused', { reason: 'invalid_json_body', status: 400, method: c.req.method, path: c.req.path, error: err.message });
    return c.json({ error: 'Bad Request', message: 'Invalid JSON body' }, 400);
  }
  console.error('Public API error:', { method: c.req.method, path: c.req.path, status: 500 }, err);
  return c.json({ error: 'Internal Server Error', message: 'Request failed.' }, 500);
});

export default app;
export { SitesState } from './sites-state';
export { VmRestartState } from './vm-restart-state';
export { UserChatStarState } from './chat-star-state';
export { TeamAccessDurableObject as TeamAccessState } from './team-access-durable-object';

// Cloudflare still has this Durable Object class on the live worker.
// Keep the export so script uploads are not rejected with code 10064.
export class DevicePresenceDurableObject {
  fetch(): Response {
    return new Response(null, { status: 204 });
  }
}

// Private consistent state for cross-colo Realtime session authorization and handshakes.
export { RealtimeSessionState } from './realtime-session-state';

export { UserNotificationEventState } from './notification-event-state';

export { MusicJobState } from './music-job-state';


export { MobileSubscriptionExpiryState } from './mobile-subscription-expiry-state';

export { PasskeyState } from './passkey-state';

export { HostedRelayState } from './remote-access/hosted-relay-state';
