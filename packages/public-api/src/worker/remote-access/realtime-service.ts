import type { Context } from 'hono';
import type { RemoteChatEnv } from './contracts';

type HonoRequestContext = Context;

type RemoteDesktopRealtimeHandlerDependencies = {
  applyCorsHeaders: (headers: Headers, origin: string | undefined, env: RemoteChatEnv) => void;
  applySecurityHeaders: (headers: Headers, nonce: string, allowedOrigins?: string[]) => void;
  generateNonce: () => string;
  getRemoteEnv: (c: HonoRequestContext) => RemoteChatEnv;
  parseAllowedOrigins: (env: RemoteChatEnv) => string[];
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
