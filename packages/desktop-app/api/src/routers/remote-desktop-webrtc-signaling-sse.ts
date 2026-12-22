import type { Response } from 'express';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { RemoteDesktopWebRtcService } from '../services/core/desktop/remote-desktop-webrtc-service';
import { recheckLiveViewerTeamRemoval } from '../services/remote/team-removal-live-recheck';
import { writeRemoteSseComment, writeRemoteSseData } from './remote-access-sse';

type Session = NonNullable<ReturnType<RemoteDesktopWebRtcService['getSession']>>;
type Role = Parameters<RemoteDesktopWebRtcService['getEventsSince']>[2];

/** Stream only the session already authorized by the signaling route. */
export function streamRemoteDesktopSignaling(
  req: RemoteAccessRequest,
  res: Response,
  signaling: Pick<RemoteDesktopWebRtcService, 'getEventsSince' | 'onChange'>,
  session: Session,
  role: Role,
  cursor: number
): void {
  const { sessionId, chatSessionId, employeeId, remoteClientSessionId } = session;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');

  const publish = (heartbeat = false) => {
    if (res.destroyed || res.writableEnded) return;
    const current = signaling.getEventsSince(sessionId, cursor, role, heartbeat);
    if (!current || current.session.chatSessionId !== chatSessionId ||
        current.session.employeeId !== employeeId ||
        (remoteClientSessionId && current.session.remoteClientSessionId !== remoteClientSessionId)) {
      res.end();
      return;
    }
    // A persisted heartbeat can synchronously notify us before its own read returns.
    const events = current.events.filter(event => event.timestamp > cursor);
    if (!events.length && !heartbeat) return;
    cursor = events.reduce((latest, event) => Math.max(latest, event.timestamp), cursor);
    if (!writeRemoteSseData(req, res, {
      events,
      session: {
        viewerLastSeenAt: current.session.viewerLastSeenAt,
        hostLastSeenAt: current.session.hostLastSeenAt,
        hasAnswer: Boolean(current.session.answerSdp),
      },
    })) res.end();
  };

  const unsubscribe = signaling.onChange(() => publish());
  // Keep the existing signaling lease alive without any requests from the viewer.
  const heartbeat = setInterval(() => {
    // Nothing re-admits the viewer during this renewal, so apply team removals here.
    // A removed account's revocation deletes the session, which ends this stream.
    // Deleting a session notifies nobody, so look again as soon as the check finishes.
    if (role === 'viewer') void recheckLiveViewerTeamRemoval(session.viewerEmail ?? req.remoteUser?.email)
      .then(() => publish(), () => undefined);
    publish(true);
  }, 15_000);
  heartbeat.unref();
  res.once('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });

  if (writeRemoteSseComment(req, res, 'signaling connected')) publish(true);
  else res.end();
}
