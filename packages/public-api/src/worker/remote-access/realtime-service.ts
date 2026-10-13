import type { Context } from 'hono';
import type { ManagedDeviceRegistryEntry } from '../managed-device-registry-types';
import type { AuthenticatedUser, ProxiedRequestOptions, RemoteChatEnv } from './contracts';

type HonoRequestContext = Context;

type ProxiedRequestBuilder = (
  env: RemoteChatEnv,
  original: Request,
  targetUrl: string,
  user: AuthenticatedUser | null,
  agentId: string | null,
  bodyBuffer?: ArrayBuffer | null,
  options?: ProxiedRequestOptions
) => Promise<Request>;

type UserDeviceAccessAuthorizer = (
  c: HonoRequestContext,
  userId: string,
  requestedDeviceId: string,
  viewerEmail?: string | null
) => Promise<boolean>;

type WorkspaceTunnelResolver = (
  c: HonoRequestContext,
  workspaceId: string | null,
  userId: string,
  requestedDeviceId: string | null,
  requestedDeviceSource: 'query',
  nonce: string,
  viewerEmail?: string | null
) => Promise<string | Response>;

export type RemoteDesktopRealtimeHandlerDependencies = {
  applyCorsHeaders: (headers: Headers, origin: string | undefined, env: RemoteChatEnv) => void;
  applySecurityHeaders: (headers: Headers, nonce: string, allowedOrigins?: string[]) => void;
  asRecord: (value: unknown) => Record<string, unknown> | null;
  authorizeUserDeviceAccess: UserDeviceAccessAuthorizer;
  createProxiedRequest: ProxiedRequestBuilder;
  generateNonce: () => string;
  getRegisteredAuthenticatedUserId: (user: AuthenticatedUser) => string | null;
  getRemoteEnv: (c: HonoRequestContext) => RemoteChatEnv;
  managedDeviceRegistryById: Map<string, ManagedDeviceRegistryEntry>;
  parseAllowedOrigins: (env: RemoteChatEnv) => string[];
  resolveAuthenticatedUser: (c: HonoRequestContext) => Promise<AuthenticatedUser | null>;
  resolveWorkspaceTunnelBaseUrl: WorkspaceTunnelResolver;
  trimOptionalString: (value: unknown) => string | null;
};

/** Provider-terminated media/control is retired; ICE/TURN endpoints remain independent. */
export const createRemoteDesktopRealtimeHandlers = (
  dependencies: RemoteDesktopRealtimeHandlerDependencies
) => {
  const directRequired = async (c: HonoRequestContext): Promise<Response> => {
    const env = dependencies.getRemoteEnv(c);
    const response = c.json({
      error: 'Direct WebRTC with an authenticated encrypted runtime session is required.',
      code: 'direct_webrtc_required',
      transport: 'direct-webrtc',
    }, 410);
    dependencies.applySecurityHeaders(response.headers, dependencies.generateNonce(), dependencies.parseAllowedOrigins(env));
    dependencies.applyCorsHeaders(response.headers, c.req.header('Origin'), env);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  };
  return {
    createSession: directRequired,
    closeSession: directRequired,
    addTracks: directRequired,
    renegotiateSession: directRequired,
    closeTracks: directRequired,
    establishDataChannel: directRequired,
    addDataChannels: directRequired,
    updateDataChannels: directRequired,
    closeDataChannels: directRequired,
    getOrchestration: directRequired,
  };
};
