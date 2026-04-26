import type { Context, MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { infoLog } from '../core/info-logging';
import type { AuthenticatedScopeUser } from '../services/company-scope-access-service';
import type {
  DeviceRegistration,
  ProxyAttemptRawResult,
  ProxyAttemptResult,
  RemoteComputerContext,
  UserTunnelRecord,
} from './remote-computer-worker-types';

type AuthenticatedUser = AuthenticatedScopeUser | undefined;

export type RemoteComputerWorkerDependencies = {
  requireAuth: MiddlewareHandler;
  loadUserTunnelRecord: (c: Context, userId: string) => Promise<UserTunnelRecord | null>;
  findDeviceById: (record: UserTunnelRecord, deviceId: string) => DeviceRegistration | null;
  getEnabledDevices: (record: UserTunnelRecord) => DeviceRegistration[];
  createSignedTunnelAuthHeaders: (
    c: Context,
    input: {
      oauthEmail: string;
      userId: string;
      path: string;
      method: string;
      body?: unknown;
    }
  ) => Promise<Record<string, string>>;
  forwardRemoteSessionHeaders: (
    c: Context,
    headers: Record<string, string>,
    input: {
      userId: string;
      requestedDeviceId?: string | null;
      endpoint: string;
    }
  ) => Promise<{ remoteSession: string | null; source?: string }>;
  proxyDesktopWithRetriesRaw: (
    c: Context,
    userId: string,
    tunnelRecord: UserTunnelRecord,
    requestFactory: (tunnelUrl: string) => { url: string; init: RequestInit }
  ) => Promise<ProxyAttemptRawResult>;
  proxyDesktopWithDeviceFallback: (
    c: Context,
    userId: string,
    tunnelRecord: UserTunnelRecord,
    enabledDevices: DeviceRegistration[],
    requestFactory: (tunnelUrl: string) => { url: string; init: RequestInit },
    debugLabel: string
  ) => Promise<ProxyAttemptRawResult>;
  proxyDesktopWithRetries: (
    c: Context,
    userId: string,
    tunnelRecord: UserTunnelRecord,
    requestFactory: (tunnelUrl: string) => { url: string; init: RequestInit }
  ) => Promise<ProxyAttemptResult>;
  appendRemoteChatDeviceCookie: (
    headers: Headers,
    requestUrl: string,
    deviceId: string | null | undefined
  ) => void;
  clearRemoteSessionCookies: (headers: Headers, requestUrl: string) => void;
  storeDeviceSessionTokenMapping: (
    env: unknown,
    userId: string,
    deviceId: string,
    remoteSession: string
  ) => Promise<void>;
  buildTunnelPath: (tunnelUrl: string, relativePath: string, env: unknown) => string;
  logProxyAuthFailure: (label: string, response: Response, userId: string) => Promise<void>;
  resolveRemoteComputerContext: (
    c: Context,
    input: {
      viewer: AuthenticatedScopeUser;
      requestedDeviceId?: string | null;
      endpoint: string;
    }
  ) => Promise<RemoteComputerContext | null>;
  toStatusCode: (status: number) => ContentfulStatusCode;
};

const getAuthenticatedUser = (c: Context): AuthenticatedUser => {
  return c.get('authenticatedUser') as AuthenticatedScopeUser | undefined;
};

const buildDeviceSelectionError = (enabledDevices: DeviceRegistration[]) => ({
  error: 'Bad Request',
  message: 'Multiple devices are enabled. Provide a deviceId to target a device.',
  availableDevices: enabledDevices.map(device => ({
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    enabled: device.enabled,
    lastSeen: device.lastSeen,
  })),
});

const buildRemoteTunnelMissing = () => ({
  error: 'Not Found',
  message: 'No remote access tunnel registered. Please enable remote access in desktop app.',
});

const buildRemoteDisabled = () => ({
  error: 'Forbidden',
  message: 'Remote access is disabled',
});

const buildRemoteUnavailable = () => ({
  error: 'Service Unavailable',
  message: 'Desktop tunnel is temporarily unavailable while reconnecting. Please retry shortly.',
});

export const createRemoteComputerWorker = (deps: RemoteComputerWorkerDependencies) => {
  const app = new Hono();

  app.get('/me/agents', deps.requireAuth, async c => {
    try {
      const authenticatedUser = getAuthenticatedUser(c);
      const requestedDeviceId =
        c.req.query('remoteDeviceId')?.trim() || c.req.query('deviceId')?.trim();

      infoLog(
        `🔍 [Proxy] Authenticated user: userId=${authenticatedUser?.id}, email=${authenticatedUser?.email}, deviceId=${requestedDeviceId ?? 'none'}`
      );

      if (!authenticatedUser?.id || !authenticatedUser?.email) {
        return c.json({ error: 'Forbidden', message: 'Missing authentication data' }, 403);
      }

      const computerContext = await deps.resolveRemoteComputerContext(c, {
        viewer: authenticatedUser,
        requestedDeviceId,
        endpoint: '/me/agents',
      });
      if (!computerContext) {
        return c.json(buildRemoteTunnelMissing(), 404);
      }

      const requestedDevice = requestedDeviceId ? computerContext.deviceRecord : null;

      if (requestedDeviceId && !requestedDevice) {
        return c.json(
          {
            error: 'Not Found',
            message: `Device "${requestedDeviceId}" is not registered or is offline.`,
          },
          404
        );
      }

      const enabledDevices = requestedDevice
        ? [requestedDevice]
        : deps.getEnabledDevices(computerContext.tunnelRecord);
      if (enabledDevices.length === 0) {
        return c.json(
          { error: 'Forbidden', message: 'Remote access is disabled or no devices are enabled' },
          403
        );
      }
      if (!requestedDevice && enabledDevices.length > 1) {
        return c.json(buildDeviceSelectionError(enabledDevices), 400);
      }

      const baseHeaders = await deps.createSignedTunnelAuthHeaders(c, {
        oauthEmail: computerContext.viewerEmail,
        userId: computerContext.viewerUserId,
        path: '/remote-access/user/api/agents',
        method: 'GET',
      });
      const remoteSessionForward = await deps.forwardRemoteSessionHeaders(c, baseHeaders, {
        userId: computerContext.viewerUserId,
        requestedDeviceId: requestedDeviceId ?? null,
        endpoint: '/me/agents',
      });

      const device = enabledDevices[0];
      const proxyResult = await deps.proxyDesktopWithRetriesRaw(
        c,
        computerContext.ownerUserId,
        { userId: computerContext.tunnelRecord.userId, devices: [device] },
        tunnelUrl => ({
          url: deps.buildTunnelPath(tunnelUrl, '/remote-access/user/api/agents', c.env),
          init: { method: 'GET', headers: baseHeaders },
        })
      );

      if (!proxyResult.ok) {
        if (proxyResult.reason === 'missing') return c.json(buildRemoteTunnelMissing(), 404);
        if (proxyResult.reason === 'disabled') return c.json(buildRemoteDisabled(), 403);
        console.error(
          `❌ [Proxy] Failed to retrieve agents from desktop tunnel after retries for viewer ${computerContext.viewerUserId} via owner ${computerContext.ownerUserId}:`,
          proxyResult.details
        );
        return c.json(buildRemoteUnavailable(), 502);
      }

      const proxiedResponse = proxyResult.response;
      if (proxiedResponse.status === 401) {
        await deps.logProxyAuthFailure('Agents', proxiedResponse, computerContext.viewerUserId);
      }
      if (proxiedResponse.ok && device.deviceId && remoteSessionForward.remoteSession) {
        await deps.storeDeviceSessionTokenMapping(
          c.env,
          computerContext.viewerUserId,
          device.deviceId,
          remoteSessionForward.remoteSession
        );
      }
      const headers = new Headers(proxiedResponse.headers);
      deps.appendRemoteChatDeviceCookie(headers, c.req.url, device.deviceId);
      if (remoteSessionForward.source === 'dropped-mismatch') {
        deps.clearRemoteSessionCookies(headers, c.req.url);
      }
      return new Response(proxiedResponse.body, {
        status: proxiedResponse.status,
        headers,
      });
    } catch (error) {
      console.error('Agents proxy error:', error);
      return c.json(
        {
          error: 'Internal Server Error',
          message: error instanceof Error ? error.message : 'Failed to proxy request',
        },
        500
      );
    }
  });

  const handleTypedToolExecutionProxy = async (c: Context) => {
    try {
      const authenticatedUser = getAuthenticatedUser(c);
      const agentId = c.req.param('agentId')?.trim();
      const requestedDeviceId =
        c.req.query('remoteDeviceId')?.trim() || c.req.query('deviceId')?.trim();

      infoLog(
        `🔍 [Proxy] Tool execute: userId=${authenticatedUser?.id ?? 'missing'}, email=${authenticatedUser?.email ?? 'missing'}, agentId=${agentId ?? 'missing'}, deviceId=${requestedDeviceId ?? 'none'}`
      );

      if (!authenticatedUser?.id || !authenticatedUser?.email) {
        return c.json({ error: 'Forbidden', message: 'Missing authentication data' }, 403);
      }
      if (!agentId) {
        return c.json({ error: 'Bad Request', message: 'agentId is required' }, 400);
      }

      const computerContext = await deps.resolveRemoteComputerContext(c, {
        viewer: authenticatedUser,
        requestedDeviceId,
        endpoint: '/me/agents/:agentId/tools/execute',
      });

      console.log(
        `🛰️ [Proxy] Tool execute computer context: found=${Boolean(computerContext)} viewer=${authenticatedUser.id} deviceId=${requestedDeviceId ?? 'none'}`
      );

      if (!computerContext) {
        console.warn(
          `⚠️ [Proxy] Tool execute missing computer context: viewer=${authenticatedUser.id} email=${authenticatedUser.email} deviceId=${requestedDeviceId ?? 'none'}`
        );
        return c.json(buildRemoteTunnelMissing(), 404);
      }

      const requestedDevice = requestedDeviceId ? computerContext.deviceRecord : null;
      if (requestedDeviceId && !requestedDevice) {
        return c.json(
          {
            error: 'Not Found',
            message: `Device "${requestedDeviceId}" is not registered or is offline.`,
          },
          404
        );
      }

      const enabledDevices = requestedDevice
        ? [requestedDevice]
        : deps.getEnabledDevices(computerContext.tunnelRecord);
      if (enabledDevices.length === 0) {
        return c.json(
          { error: 'Forbidden', message: 'Remote access is disabled or no devices are enabled' },
          403
        );
      }
      if (!requestedDevice && enabledDevices.length > 1) {
        return c.json(
          {
            error: 'Bad Request',
            message: 'Multiple devices are enabled. Provide a remoteDeviceId to target a device.',
            availableDevices: enabledDevices.map(device => ({
              deviceId: device.deviceId,
              deviceName: device.deviceName,
              enabled: device.enabled,
              lastSeen: device.lastSeen,
            })),
          },
          400
        );
      }

      const requestBody = await c.req.text();
      const queryEntries = Object.entries(c.req.query()).reduce<string[][]>(
        (entries, [key, value]) => {
          if (key === 'remoteDeviceId' || key === 'deviceId') {
            return entries;
          }
          if (typeof value !== 'string') {
            return entries;
          }
          entries.push([key, value]);
          return entries;
        },
        []
      );
      const queryString = new URLSearchParams(queryEntries).toString();
      const relativePath = `/remote-access/user/api/agents/${encodeURIComponent(agentId)}/tools/execute${queryString ? `?${queryString}` : ''}`;
      console.log(
        `🧭 [Proxy] Tool execute target: relativePath=${relativePath} owner=${computerContext.ownerUserId} viewer=${computerContext.viewerUserId}`
      );
      const baseHeaders = await deps.createSignedTunnelAuthHeaders(c, {
        oauthEmail: computerContext.viewerEmail,
        userId: computerContext.viewerUserId,
        path: relativePath,
        method: 'POST',
        body: requestBody,
      });

      const remoteSessionForward = await deps.forwardRemoteSessionHeaders(c, baseHeaders, {
        userId: computerContext.viewerUserId,
        requestedDeviceId: requestedDeviceId ?? null,
        endpoint: '/me/agents/:agentId/tools/execute',
      });

      const device = enabledDevices[0];
      const proxyResult = await deps.proxyDesktopWithRetriesRaw(
        c,
        computerContext.ownerUserId,
        { userId: computerContext.tunnelRecord.userId, devices: [device] },
        tunnelUrl => ({
          url: deps.buildTunnelPath(tunnelUrl, relativePath, c.env),
          init: {
            method: 'POST',
            headers: baseHeaders,
            body: requestBody,
          },
        })
      );

      if (!proxyResult.ok) {
        console.warn(
          `⚠️ [Proxy] Tool execute proxy failure: reason=${proxyResult.reason} details=${proxyResult.details}`
        );
        if (proxyResult.reason === 'missing') return c.json(buildRemoteTunnelMissing(), 404);
        if (proxyResult.reason === 'disabled') return c.json(buildRemoteDisabled(), 403);
        console.error(
          `❌ [Proxy] Failed to execute tool from desktop tunnel after retries for viewer ${computerContext.viewerUserId} via owner ${computerContext.ownerUserId}:`,
          proxyResult.details
        );
        return c.json(buildRemoteUnavailable(), 502);
      }

      const proxiedResponse = proxyResult.response;
      if (!proxiedResponse.ok) {
        const errorPreview = await proxiedResponse
          .clone()
          .text()
          .catch(() => '');
        infoLog(
          `⚠️ [Proxy] Tool execute upstream non-OK: status=${proxiedResponse.status} body=${errorPreview.slice(0, 300)}`
        );
      }
      if (proxiedResponse.status === 401) {
        await deps.logProxyAuthFailure(
          'Tool execute',
          proxiedResponse,
          computerContext.viewerUserId
        );
      }
      if (proxiedResponse.ok && device.deviceId && remoteSessionForward.remoteSession) {
        await deps.storeDeviceSessionTokenMapping(
          c.env,
          computerContext.viewerUserId,
          device.deviceId,
          remoteSessionForward.remoteSession
        );
      }
      const headers = new Headers(proxiedResponse.headers);
      deps.appendRemoteChatDeviceCookie(headers, c.req.url, device.deviceId);
      if (remoteSessionForward.source === 'dropped-mismatch') {
        deps.clearRemoteSessionCookies(headers, c.req.url);
      }
      return new Response(proxiedResponse.body, {
        status: proxiedResponse.status,
        headers,
      });
    } catch (error) {
      console.error('Tool execute proxy error:', error);
      return c.json(
        {
          error: 'Internal Server Error',
          message: error instanceof Error ? error.message : 'Failed to proxy request',
        },
        500
      );
    }
  };

  app.post('/me/agents/:agentId/tools/execute', deps.requireAuth, handleTypedToolExecutionProxy);

  const registerChatGetProxy = (
    routePath: string,
    endpoint: string,
    relativePathBuilder: (c: Context, queryString: string) => string,
    debugLabel: string
  ) => {
    app.get(routePath, deps.requireAuth, async c => {
      try {
        const authenticatedUser = getAuthenticatedUser(c);
        const requestedDeviceId =
          c.req.query('remoteDeviceId')?.trim() || c.req.query('deviceId')?.trim();

        infoLog(
          `🔍 [Proxy] ${debugLabel}: userId=${authenticatedUser?.id}, email=${authenticatedUser?.email}, deviceId=${requestedDeviceId ?? 'none'}`
        );

        if (!authenticatedUser?.id || !authenticatedUser?.email) {
          return c.json({ error: 'Forbidden', message: 'Missing authentication data' }, 403);
        }

        const computerContext = await deps.resolveRemoteComputerContext(c, {
          viewer: authenticatedUser,
          requestedDeviceId,
          endpoint,
        });
        if (!computerContext) {
          return c.json(buildRemoteTunnelMissing(), 404);
        }

        const requestedDevice = requestedDeviceId ? computerContext.deviceRecord : null;
        if (requestedDeviceId && !requestedDevice) {
          return c.json(
            {
              error: 'Not Found',
              message: `Device "${requestedDeviceId}" is not registered or is offline.`,
            },
            404
          );
        }

        const enabledDevices = requestedDevice
          ? [requestedDevice]
          : deps.getEnabledDevices(computerContext.tunnelRecord);
        if (enabledDevices.length === 0) {
          return c.json(
            { error: 'Forbidden', message: 'Remote access is disabled or no devices are enabled' },
            403
          );
        }
        if (!requestedDevice && enabledDevices.length > 1) {
          return c.json(buildDeviceSelectionError(enabledDevices), 400);
        }

        const queryParams = c.req.query();
        const queryEntries = Object.entries(queryParams).filter(
          ([key]) => key !== 'deviceId' && key !== 'remoteDeviceId'
        );
        const queryString = new URLSearchParams(queryEntries as string[][]).toString();
        const relativePath = relativePathBuilder(c, queryString);
        const baseHeaders = await deps.createSignedTunnelAuthHeaders(c, {
          oauthEmail: computerContext.viewerEmail,
          userId: computerContext.viewerUserId,
          path: relativePath,
          method: 'GET',
        });
        const remoteSessionForward = await deps.forwardRemoteSessionHeaders(c, baseHeaders, {
          userId: computerContext.viewerUserId,
          requestedDeviceId: requestedDeviceId ?? null,
          endpoint,
        });

        const proxyResult = await deps.proxyDesktopWithDeviceFallback(
          c,
          computerContext.ownerUserId,
          computerContext.tunnelRecord,
          enabledDevices,
          tunnelUrl => ({
            url: deps.buildTunnelPath(tunnelUrl, relativePath, c.env),
            init: { method: 'GET', headers: baseHeaders },
          }),
          debugLabel
        );

        if (!proxyResult.ok) {
          if (proxyResult.reason === 'missing') return c.json(buildRemoteTunnelMissing(), 404);
          if (proxyResult.reason === 'disabled') return c.json(buildRemoteDisabled(), 403);
          console.error(
            `❌ [Proxy] Failed to retrieve ${debugLabel} from desktop tunnel after retries for viewer ${computerContext.viewerUserId} via owner ${computerContext.ownerUserId}:`,
            proxyResult.details
          );
          return c.json(buildRemoteUnavailable(), 502);
        }

        const proxiedResponse = proxyResult.response;
        if (
          proxiedResponse.ok &&
          enabledDevices[0]?.deviceId &&
          remoteSessionForward.remoteSession
        ) {
          await deps.storeDeviceSessionTokenMapping(
            c.env,
            computerContext.viewerUserId,
            enabledDevices[0].deviceId,
            remoteSessionForward.remoteSession
          );
        }
        const headers = new Headers(proxiedResponse.headers);
        deps.appendRemoteChatDeviceCookie(headers, c.req.url, enabledDevices[0]?.deviceId ?? null);
        if (remoteSessionForward.source === 'dropped-mismatch') {
          deps.clearRemoteSessionCookies(headers, c.req.url);
        }
        return new Response(proxiedResponse.body, {
          status: proxiedResponse.status,
          headers,
        });
      } catch (error) {
        console.error(`${debugLabel} proxy error:`, error);
        return c.json(
          {
            error: 'Internal Server Error',
            message: error instanceof Error ? error.message : 'Failed to proxy request',
          },
          500
        );
      }
    });
  };

  registerChatGetProxy(
    '/me/chats',
    '/me/chats',
    (_c, queryString) => `/remote-access/user/api/chats${queryString ? `?${queryString}` : ''}`,
    'chats'
  );
  registerChatGetProxy(
    '/me/chats/search',
    '/me/chats/search',
    (_c, queryString) =>
      `/remote-access/user/api/chats/search${queryString ? `?${queryString}` : ''}`,
    'chats search'
  );
  registerChatGetProxy(
    '/me/chats/:sessionId',
    '/me/chats/:sessionId',
    (c, queryString) =>
      `/remote-access/user/api/chats/${encodeURIComponent(c.req.param('sessionId') ?? '')}${queryString ? `?${queryString}` : ''}`,
    'chat session'
  );
  registerChatGetProxy(
    '/me/provider-settings',
    '/me/provider-settings',
    (_c, queryString) =>
      `/remote-access/user/api/provider-settings${queryString ? `?${queryString}` : ''}`,
    'provider settings'
  );
  registerChatGetProxy(
    '/me/provider-models',
    '/me/provider-models',
    (_c, queryString) =>
      `/remote-access/user/api/provider-models${queryString ? `?${queryString}` : ''}`,
    'provider models'
  );
  registerChatGetProxy(
    '/me/computer-metrics',
    '/me/computer-metrics',
    (_c, queryString) =>
      `/remote-access/user/api/computer-metrics${queryString ? `?${queryString}` : ''}`,
    'computer metrics'
  );

  app.put('/me/provider-settings', deps.requireAuth, async c => {
    try {
      const authenticatedUser = getAuthenticatedUser(c);
      const requestedDeviceId =
        c.req.query('remoteDeviceId')?.trim() || c.req.query('deviceId')?.trim();

      if (!authenticatedUser?.id || !authenticatedUser?.email) {
        return c.json({ error: 'Forbidden', message: 'Missing authentication data' }, 403);
      }

      const computerContext = await deps.resolveRemoteComputerContext(c, {
        viewer: authenticatedUser,
        requestedDeviceId,
        endpoint: '/me/provider-settings',
      });

      if (!computerContext) {
        return c.json(buildRemoteTunnelMissing(), 404);
      }

      const requestedDevice = requestedDeviceId ? computerContext.deviceRecord : null;
      if (requestedDeviceId && !requestedDevice) {
        return c.json(
          {
            error: 'Not Found',
            message: `Device "${requestedDeviceId}" is not registered or is offline.`,
          },
          404
        );
      }

      const enabledDevices = requestedDevice
        ? [requestedDevice]
        : deps.getEnabledDevices(computerContext.tunnelRecord);
      if (enabledDevices.length === 0) {
        return c.json(
          { error: 'Forbidden', message: 'Remote access is disabled or no devices are enabled' },
          403
        );
      }
      if (!requestedDevice && enabledDevices.length > 1) {
        return c.json(buildDeviceSelectionError(enabledDevices), 400);
      }

      const requestBody = await c.req.text();
      const baseHeaders = await deps.createSignedTunnelAuthHeaders(c, {
        oauthEmail: computerContext.viewerEmail,
        userId: computerContext.viewerUserId,
        path: '/remote-access/user/api/provider-settings',
        method: 'PUT',
        body: requestBody,
      });

      const remoteSessionForward = await deps.forwardRemoteSessionHeaders(c, baseHeaders, {
        userId: computerContext.viewerUserId,
        requestedDeviceId: requestedDeviceId ?? null,
        endpoint: '/me/provider-settings',
      });

      const device = enabledDevices[0];
      const proxyResult = await deps.proxyDesktopWithRetriesRaw(
        c,
        computerContext.ownerUserId,
        { userId: computerContext.tunnelRecord.userId, devices: [device] },
        tunnelUrl => ({
          url: deps.buildTunnelPath(tunnelUrl, '/remote-access/user/api/provider-settings', c.env),
          init: {
            method: 'PUT',
            headers: baseHeaders,
            body: requestBody,
          },
        })
      );

      if (!proxyResult.ok) {
        if (proxyResult.reason === 'missing') return c.json(buildRemoteTunnelMissing(), 404);
        if (proxyResult.reason === 'disabled') return c.json(buildRemoteDisabled(), 403);
        return c.json(buildRemoteUnavailable(), 502);
      }

      const proxiedResponse = proxyResult.response;
      if (proxiedResponse.status === 401) {
        await deps.logProxyAuthFailure(
          'Provider settings',
          proxiedResponse,
          computerContext.viewerUserId
        );
      }
      if (proxiedResponse.ok && device.deviceId && remoteSessionForward.remoteSession) {
        await deps.storeDeviceSessionTokenMapping(
          c.env,
          computerContext.viewerUserId,
          device.deviceId,
          remoteSessionForward.remoteSession
        );
      }
      const headers = new Headers(proxiedResponse.headers);
      deps.appendRemoteChatDeviceCookie(headers, c.req.url, device.deviceId);
      if (remoteSessionForward.source === 'dropped-mismatch') {
        deps.clearRemoteSessionCookies(headers, c.req.url);
      }
      return new Response(proxiedResponse.body, {
        status: proxiedResponse.status,
        headers,
      });
    } catch (error) {
      console.error('Provider settings proxy error:', error);
      return c.json(
        {
          error: 'Internal Server Error',
          message: error instanceof Error ? error.message : 'Failed to proxy request',
        },
        500
      );
    }
  });

  return app;
};
