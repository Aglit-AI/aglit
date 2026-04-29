import type { IncomingMessage, ServerResponse } from 'http';
import { createServer } from 'http';
import httpProxy from 'http-proxy';
import type { HostAgentWorkspaceDefinition } from '@aglit-ai/types';
import type { HostAgentConfig } from '../config';
import { HostAgentService } from '../services/host-agent-service';

const readJsonBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const rawBody = Buffer.concat(chunks).toString('utf8').trim();
  return rawBody ? JSON.parse(rawBody) : null;
};

const respondJson = (response: ServerResponse, statusCode: number, payload: unknown): void => {
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
};

const sendError = (response: ServerResponse, statusCode: number, message: string): void => {
  respondJson(response, statusCode, { error: message });
};

const authorizeRequest = (request: IncomingMessage, config: HostAgentConfig): string | null => {
  if (!config.authToken) {
    return null;
  }
  const actual = request.headers.authorization || '';
  const expected = `Bearer ${config.authToken}`;
  return actual === expected ? null : 'Unauthorized';
};

const stableHash = (value: string): number => {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
};

const deriveWorkspaceProxyTarget = (workspaceId: string, kind: 'runtime' | 'novnc'): string => {
  const hash = stableHash(workspaceId);
  const port = kind === 'runtime' ? 7100 + (hash % 1000) : 6100 + (hash % 1000);
  return `http://127.0.0.1:${port}`;
};

const deriveWorkspaceIdFromManagedDeviceId = (deviceId: string): string | null => {
  const trimmed = deviceId.trim();
  if (!trimmed.startsWith('vm-device:')) {
    return null;
  }
  const segments = trimmed.split(':');
  const userSegment = segments[segments.length - 1]?.trim();
  if (!userSegment) {
    return null;
  }
  return `ws_${userSegment.replace(/[^a-z0-9_]+/gi, '_').replace(/^_+|_+$/g, '') || 'user'}`;
};

const resolveManagedRuntimeWorkspaceId = (url: URL): string | null => {
  const explicitWorkspaceId = url.searchParams.get('backingWorkspaceId')?.trim();
  if (explicitWorkspaceId) {
    return explicitWorkspaceId;
  }

  const requestedWorkspaceId = url.searchParams.get('workspaceId')?.trim();
  if (requestedWorkspaceId?.startsWith('ws_')) {
    return requestedWorkspaceId;
  }

  const requestedDeviceId = url.searchParams.get('deviceId')?.trim();
  if (requestedDeviceId) {
    return deriveWorkspaceIdFromManagedDeviceId(requestedDeviceId);
  }

  return null;
};

const isManagedRuntimePath = (pathname: string): boolean =>
  pathname === '/remote-access/workspaces' || pathname.startsWith('/remote-access/workspaces/');

export const createHostAgentServer = (config: HostAgentConfig, service: HostAgentService) => {
  const proxy = httpProxy.createProxyServer({
    changeOrigin: true,
    ws: true,
    xfwd: true,
  });

  proxy.on('error', (error, _request, response) => {
    if (response && 'writeHead' in response) {
      const httpResponse = response as ServerResponse;
      if (!httpResponse.headersSent) {
        httpResponse.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      }
      httpResponse.end(
        JSON.stringify({
          error: error instanceof Error ? error.message : 'Proxy request failed',
        })
      );
    }
  });

  const server = createServer(async (request, response) => {
    try {
      const method = request.method || 'GET';
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      const path = url.pathname;
      const noVncPath = path.startsWith('/remote-access/workspaces/')
        ? path.slice('/remote-access/workspaces'.length)
        : path;
      const managedRuntimeWorkspaceId = isManagedRuntimePath(path)
        ? resolveManagedRuntimeWorkspaceId(url)
        : null;

      const isWorkspaceProxyPath =
        /^\/v1\/workspaces\/[^/]+\/(?:novnc|runtime)(?:\/.*)?$/.test(noVncPath) ||
        (isManagedRuntimePath(path) && Boolean(managedRuntimeWorkspaceId));
      const requiresControlPlaneAuth =
        !isWorkspaceProxyPath &&
        (!(method === 'GET' || method === 'HEAD') || !noVncPath.startsWith('/v1/workspaces/'));
      const authError = authorizeRequest(request, config);
      if (requiresControlPlaneAuth && authError) {
        sendError(response, 401, authError);
        return;
      }

      if (method === 'GET' && path === '/healthz') {
        respondJson(response, 200, { ok: true, hostId: config.hostId });
        return;
      }

      if (method === 'GET' && path === '/v1/hosts/self') {
        respondJson(response, 200, await service.getCapabilities());
        return;
      }

      const hostControlMatch = path.match(
        /^\/v1\/host-control\/workspaces\/([^/]+)\/(wake|prewarm|sleep|status)$/
      );
      if (hostControlMatch) {
        if (authError) {
          sendError(response, 401, authError);
          return;
        }

        const workspaceId = decodeURIComponent(hostControlMatch[1] || '');
        const action = hostControlMatch[2] || '';

        if ((action === 'wake' || action === 'prewarm') && method === 'POST') {
          respondJson(response, 200, await service.startWorkspace(workspaceId));
          return;
        }
        if (action === 'sleep' && method === 'POST') {
          respondJson(response, 200, await service.suspendWorkspace(workspaceId));
          return;
        }
        if (action === 'status' && method === 'GET') {
          const status = await service.getWorkspaceStatus(workspaceId);
          respondJson(response, 200, {
            workspaceId,
            vmState: status.state,
            status,
          });
          return;
        }

        sendError(response, 405, 'Method not allowed');
        return;
      }

      const runtimeDebugMatch = path.match(/^\/v1\/debug\/workspaces\/([^/]+)\/runtime-target$/);
      if (method === 'GET' && runtimeDebugMatch) {
        if (authError) {
          sendError(response, 401, authError);
          return;
        }

        const workspaceId = decodeURIComponent(runtimeDebugMatch[1] || '');
        respondJson(response, 200, {
          workspaceId,
          runtimeTarget:
            (await service.getRuntimeProxyTarget(workspaceId)) ||
            deriveWorkspaceProxyTarget(workspaceId, 'runtime'),
          noVncTarget:
            (await service.getNoVncProxyTarget(workspaceId)) ||
            deriveWorkspaceProxyTarget(workspaceId, 'novnc'),
          status: await service.getWorkspaceStatus(workspaceId).catch(error => ({
            error: error instanceof Error ? error.message : 'unknown status error',
          })),
        });
        return;
      }

      if (method === 'POST' && path === '/v1/workspaces') {
        const body = (await readJsonBody(request)) as HostAgentWorkspaceDefinition | null;
        if (!body?.workspaceId || !body.userId) {
          sendError(response, 400, 'workspaceId and userId are required');
          return;
        }
        respondJson(response, 201, await service.createWorkspace(body));
        return;
      }

      if (managedRuntimeWorkspaceId && isManagedRuntimePath(path)) {
        const proxyTarget =
          (await service.getRuntimeProxyTarget(managedRuntimeWorkspaceId)) ||
          deriveWorkspaceProxyTarget(managedRuntimeWorkspaceId, 'runtime');
        request.url = `${path}${url.search}`;
        proxy.web(request, response, { target: proxyTarget });
        return;
      }

      const noVncMatch = noVncPath.match(/^\/v1\/workspaces\/([^/]+)\/novnc(\/.*)?$/);
      if (noVncMatch) {
        const workspaceId = decodeURIComponent(noVncMatch[1] || '');
        const proxiedPath = noVncMatch[2] || '/';
        const proxyTarget =
          (await service.getNoVncProxyTarget(workspaceId)) ||
          deriveWorkspaceProxyTarget(workspaceId, 'novnc');
        request.url = `${proxiedPath}${url.search}`;
        proxy.web(request, response, { target: proxyTarget });
        return;
      }

      const runtimeMatch = noVncPath.match(/^\/v1\/workspaces\/([^/]+)\/runtime(\/.*)?$/);
      if (runtimeMatch) {
        const workspaceId = decodeURIComponent(runtimeMatch[1] || '');
        const proxiedPath = runtimeMatch[2] || '/';
        const proxyTarget =
          (await service.getRuntimeProxyTarget(workspaceId)) ||
          deriveWorkspaceProxyTarget(workspaceId, 'runtime');
        request.url = `${proxiedPath}${url.search}`;
        proxy.web(request, response, { target: proxyTarget });
        return;
      }

      if (authError) {
        sendError(response, 401, authError);
        return;
      }

      const workspaceMatch = noVncPath.match(
        /^\/v1\/workspaces\/([^/]+)(?:\/(start|stop|suspend|snapshot))?$/
      );
      if (!workspaceMatch) {
        sendError(response, 404, 'Not found');
        return;
      }

      const workspaceId = decodeURIComponent(workspaceMatch[1] || '');
      const action = workspaceMatch[2] || null;

      if (method === 'GET' && !action) {
        respondJson(response, 200, await service.getWorkspaceStatus(workspaceId));
        return;
      }

      if (method === 'DELETE' && !action) {
        await service.deleteWorkspace(workspaceId);
        respondJson(response, 204, {});
        return;
      }

      if (method === 'POST' && action === 'start') {
        respondJson(response, 200, await service.startWorkspace(workspaceId));
        return;
      }
      if (method === 'POST' && action === 'stop') {
        respondJson(response, 200, await service.stopWorkspace(workspaceId));
        return;
      }
      if (method === 'POST' && action === 'suspend') {
        respondJson(response, 200, await service.suspendWorkspace(workspaceId));
        return;
      }
      if (method === 'POST' && action === 'snapshot') {
        respondJson(response, 200, await service.snapshotWorkspace(workspaceId));
        return;
      }

      sendError(response, 405, 'Method not allowed');
    } catch (error) {
      sendError(response, 500, error instanceof Error ? error.message : 'Unknown host agent error');
    }
  });

  server.on('upgrade', async (request, socket, head) => {
    try {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      const noVncPath = url.pathname.startsWith('/remote-access/workspaces/')
        ? url.pathname.slice('/remote-access/workspaces'.length)
        : url.pathname;
      const managedRuntimeWorkspaceId = isManagedRuntimePath(url.pathname)
        ? resolveManagedRuntimeWorkspaceId(url)
        : null;
      if (managedRuntimeWorkspaceId && isManagedRuntimePath(url.pathname)) {
        const proxyTarget =
          (await service.getRuntimeProxyTarget(managedRuntimeWorkspaceId)) ||
          deriveWorkspaceProxyTarget(managedRuntimeWorkspaceId, 'runtime');
        request.url = `${url.pathname}${url.search}`;
        proxy.ws(request, socket, head, { target: proxyTarget });
        return;
      }
      const noVncMatch = noVncPath.match(/^\/v1\/workspaces\/([^/]+)\/novnc(\/.*)?$/);
      if (!noVncMatch) {
        const runtimeMatch = noVncPath.match(/^\/v1\/workspaces\/([^/]+)\/runtime(\/.*)?$/);
        if (runtimeMatch) {
          const workspaceId = decodeURIComponent(runtimeMatch[1] || '');
          const proxiedPath = runtimeMatch[2] || '/';
          const proxyTarget =
            (await service.getRuntimeProxyTarget(workspaceId)) ||
            deriveWorkspaceProxyTarget(workspaceId, 'runtime');

          request.url = `${proxiedPath}${url.search}`;
          proxy.ws(request, socket, head, { target: proxyTarget });
          return;
        }
        const authError = authorizeRequest(request, config);
        if (authError) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const workspaceId = decodeURIComponent(noVncMatch[1] || '');
      const proxiedPath = noVncMatch[2] || '/';
      const proxyTarget =
        (await service.getNoVncProxyTarget(workspaceId)) ||
        deriveWorkspaceProxyTarget(workspaceId, 'novnc');

      request.url = `${proxiedPath}${url.search}`;
      proxy.ws(request, socket, head, { target: proxyTarget });
    } catch {
      socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
      socket.destroy();
    }
  });

  return server;
};
