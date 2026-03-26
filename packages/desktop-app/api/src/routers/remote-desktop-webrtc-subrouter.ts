import { Response, Router, RequestHandler } from 'express';
import { container } from 'tsyringe';
import { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware.js';
import { emitEventToSession } from '../services/chat/chat-orchestrator-service.js';
import {
  RemoteDesktopWebRtcService,
  type RemoteDesktopWebRtcSessionTarget,
} from '../services/core/desktop/remote-desktop-webrtc-service.js';
import { DesktopService } from '../services/core/desktop-automation-service.js';

export interface RemoteDesktopWebRtcSubrouterOptions {
  securityMiddleware: RequestHandler | RequestHandler[];
  cryptoMiddleware?: RequestHandler;
  validateSessionOwner?: (req: RemoteAccessRequest, res: Response, sessionId: string) => boolean;
  logPrefix: string;
}

const getRemoteDesktopWebRtcService = () => container.resolve(RemoteDesktopWebRtcService);
const getDesktopService = () => container.resolve(DesktopService);

const getRequestedTarget = (body: unknown): RemoteDesktopWebRtcSessionTarget | undefined => {
  if (!body || typeof body !== 'object') {
    return undefined;
  }

  const payload = body as Record<string, unknown>;
  const streamType =
    payload.streamType === 'desktop' ||
    payload.streamType === 'app' ||
    payload.streamType === 'browser'
      ? payload.streamType
      : undefined;
  const appId =
    typeof payload.appId === 'string' && payload.appId.trim().length > 0
      ? payload.appId.trim()
      : undefined;
  const appName =
    typeof payload.appName === 'string' && payload.appName.trim().length > 0
      ? payload.appName.trim()
      : undefined;
  const windowId =
    typeof payload.windowId === 'string' && payload.windowId.trim().length > 0
      ? payload.windowId.trim()
      : undefined;
  const windowTitle =
    typeof payload.windowTitle === 'string' && payload.windowTitle.trim().length > 0
      ? payload.windowTitle.trim()
      : undefined;
  const displayId =
    typeof payload.displayId === 'number' && Number.isFinite(payload.displayId)
      ? payload.displayId
      : null;

  if (!streamType && !appId && !appName && !windowId && !windowTitle && displayId == null) {
    return undefined;
  }

  return {
    ...(streamType ? { streamType } : {}),
    ...(appId ? { appId } : {}),
    ...(appName ? { appName } : {}),
    ...(windowId ? { windowId } : {}),
    ...(windowTitle ? { windowTitle } : {}),
    ...(displayId != null ? { displayId } : {}),
  };
};

export function addRemoteDesktopWebRtcRoutes(
  router: Router,
  options: RemoteDesktopWebRtcSubrouterOptions
): void {
  const { securityMiddleware, cryptoMiddleware, validateSessionOwner, logPrefix } = options;

  const middleware: RequestHandler[] = Array.isArray(securityMiddleware)
    ? [...securityMiddleware]
    : [securityMiddleware];
  if (cryptoMiddleware) {
    middleware.push(cryptoMiddleware);
  }

  router.post(
    '/chats/:sessionId/remote-desktop/webrtc/sessions',
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const chatSessionId = req.params?.sessionId;
        const streamId = typeof req.body?.streamId === 'string' ? req.body.streamId.trim() : '';

        if (!chatSessionId) {
          return res.status(400).json({ success: false, error: 'Session ID is required' });
        }
        if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
          return;
        }
        if (!streamId) {
          return res.status(400).json({ success: false, error: 'streamId is required' });
        }

        const requestedTarget = getRequestedTarget(req.body);
        const webrtc = getRemoteDesktopWebRtcService();
        const session = webrtc.createSession(chatSessionId, streamId, requestedTarget);
        emitEventToSession(chatSessionId, {
          type: 'remote_desktop_webrtc_request',
          sessionId: chatSessionId,
          data: {
            streamId,
            webrtcSessionId: session.sessionId,
            chatSessionId,
            ...(requestedTarget?.streamType ? { streamType: requestedTarget.streamType } : {}),
            ...(requestedTarget?.appId ? { appId: requestedTarget.appId } : {}),
            ...(requestedTarget?.appName ? { appName: requestedTarget.appName } : {}),
            ...(requestedTarget?.windowId ? { windowId: requestedTarget.windowId } : {}),
            ...(requestedTarget?.windowTitle ? { windowTitle: requestedTarget.windowTitle } : {}),
            ...(requestedTarget?.displayId != null ? { displayId: requestedTarget.displayId } : {}),
          },
          timestamp: new Date().toISOString(),
        });
        console.log(
          `📡 [${logPrefix}] Created remote desktop WebRTC session ${session.sessionId} for ${chatSessionId}/${streamId}`
        );
        return res.json({
          success: true,
          sessionId: session.sessionId,
          chatSessionId: session.chatSessionId,
          streamId: session.streamId,
          target: session.target,
          createdAt: session.createdAt,
        });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to create remote desktop WebRTC session:`, error);
        return res.status(500).json({
          success: false,
          error: error?.message || 'Failed to create remote desktop WebRTC session',
        });
      }
    }
  );

  router.get(
    '/chats/remote-desktop/webrtc/sessions',
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const since = Number.parseInt(String(req.query?.since ?? '0'), 10);
      const webrtc = getRemoteDesktopWebRtcService();
      const sessions = webrtc.listSessionsSince(Number.isFinite(since) ? since : 0);
      return res.json({ success: true, sessions });
    }
  );

  router.post(
    '/chats/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/offer',
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;
      const sdp = typeof req.body?.sdp === 'string' ? req.body.sdp : '';
      const from = req.body?.from === 'host' ? 'host' : 'viewer';

      if (!chatSessionId || !webrtcSessionId || !sdp) {
        return res
          .status(400)
          .json({ success: false, error: 'sessionId, webrtcSessionId, and sdp are required' });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const session = webrtc.setOffer(webrtcSessionId, from, sdp);
      if (!session || session.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      return res.json({
        success: true,
        sessionId: session.sessionId,
        updatedAt: session.updatedAt,
      });
    }
  );

  router.post(
    '/chats/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/answer',
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;
      const sdp = typeof req.body?.sdp === 'string' ? req.body.sdp : '';
      const from = req.body?.from === 'viewer' ? 'viewer' : 'host';

      if (!chatSessionId || !webrtcSessionId || !sdp) {
        return res
          .status(400)
          .json({ success: false, error: 'sessionId, webrtcSessionId, and sdp are required' });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const session = webrtc.setAnswer(webrtcSessionId, from, sdp);
      if (!session || session.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      return res.json({
        success: true,
        sessionId: session.sessionId,
        updatedAt: session.updatedAt,
      });
    }
  );

  router.post(
    '/chats/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/ice',
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;
      const from = req.body?.from === 'host' ? 'host' : 'viewer';
      const candidate = req.body?.candidate;

      if (!chatSessionId || !webrtcSessionId || candidate === undefined) {
        return res.status(400).json({
          success: false,
          error: 'sessionId, webrtcSessionId, and candidate are required',
        });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const session = webrtc.addIceCandidate(webrtcSessionId, from, candidate);
      if (!session || session.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      return res.json({
        success: true,
        sessionId: session.sessionId,
        updatedAt: session.updatedAt,
      });
    }
  );

  router.get(
    '/chats/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/events',
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;
      const since = Number.parseInt(String(req.query?.since ?? '0'), 10);
      const role = req.query?.role === 'host' ? 'host' : 'viewer';

      if (!chatSessionId || !webrtcSessionId) {
        return res
          .status(400)
          .json({ success: false, error: 'sessionId and webrtcSessionId are required' });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const result = webrtc.getEventsSince(
        webrtcSessionId,
        Number.isFinite(since) ? since : 0,
        role
      );
      if (!result || result.session.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      return res.json({
        success: true,
        sessionId: result.session.sessionId,
        streamId: result.session.streamId,
        events: result.events,
        updatedAt: result.session.updatedAt,
      });
    }
  );

  router.delete(
    '/chats/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId',
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;

      if (!chatSessionId || !webrtcSessionId) {
        return res
          .status(400)
          .json({ success: false, error: 'sessionId and webrtcSessionId are required' });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const session = webrtc.deleteSession(webrtcSessionId);
      if (!session || session.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }

      const resolvedAgentId =
        typeof req.resolvedAgent?.agentId === 'string' ? req.resolvedAgent.agentId.trim() : '';
      if (resolvedAgentId && session.streamId) {
        try {
          getDesktopService().stopInteractiveCapture({
            agentId: resolvedAgentId,
            sessionId: chatSessionId,
            streamId: session.streamId,
          });
        } catch (error) {
          console.warn(
            `⚠️ [${logPrefix}] Failed to stop interactive capture for closed WebRTC session:`,
            {
              agentId: resolvedAgentId,
              chatSessionId,
              streamId: session.streamId,
              error,
            }
          );
        }
      }

      return res.json({
        success: true,
        sessionId: session.sessionId,
        streamId: session.streamId,
      });
    }
  );
}
