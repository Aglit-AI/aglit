type SignalingDiagnostic = {
  route: 'connect' | 'events';
  upstreamStatus?: number;
};

const signalingDiagnostics = new WeakMap<Request, SignalingDiagnostic>();

export function beginWebRtcSignalingDiagnostic(request: Request, pathname: string) {
  const route = request.method === 'POST' &&
    /^\/remote-access\/api\/(?:devices\/[^/]+\/)?chats\/remote-desktop\/webrtc\/connect\/?$/.test(pathname)
    ? 'connect'
    : request.method === 'GET' &&
        /^\/remote-access\/api\/(?:devices\/[^/]+\/)?chats\/[^/]+\/remote-desktop\/webrtc\/sessions\/[^/]+\/events\/?$/.test(pathname)
      ? 'events'
      : null;
  if (!route) return null;
  const diagnostic: SignalingDiagnostic = { route };
  signalingDiagnostics.set(request, diagnostic);
  return diagnostic;
}

export function recordWebRtcSignalingUpstreamStatus(request: Request, status: number): void {
  const diagnostic = signalingDiagnostics.get(request);
  if (diagnostic) diagnostic.upstreamStatus = status;
}
