import { authenticateNativePipelineChannel } from './native-pipeline-channel-auth';
import { authenticateTeamEnrollmentBroadcast } from './team-enrollment-broadcast-auth';
import { desktopTeamExtension } from '../edition';
import type { NextFunction, Request, Response } from 'express';
import { getAuthenticatedRemoteChannel } from './remote-channel-principal';
import { requireTwoFactorSession } from '../routers/remote-access-two-factor-middleware';

const closed = (res: Response): boolean => res.headersSent || res.writableEnded || res.destroyed;
const continueAdmitted = (req: Request, res: Response, next: NextFunction): void => {
  if (closed(res)) return;
  if (!getAuthenticatedRemoteChannel(req)) {
    res.status(401).json({ error: 'Authenticated encrypted endpoint channel required' });
    return;
  }
  next();
};
/** A worker signature proves only the relay hop. This adapter accepts solely sealed device identity. */
export async function authenticateManagedDeviceChannel(
  req: Request,
  res: Response
): Promise<boolean> {
  if (getAuthenticatedRemoteChannel(req)?.kind === 'managed-device') return true;
  // Aglit Account Pool: a Worker-signed team-v1 dispatch, served and answered in full here.
  if (await desktopTeamExtension()?.serveTeamModelPoolDispatch(req, res)) return true;
  if (/^\/remote-access\/api\/folder-sync\/groups\/[^/]+\/exchange\/?$/i.test((req.originalUrl || req.url).split('?')[0])) {
    res.status(410).json({ error: 'file_replication_retired' });
    return true;
  }
  if (await authenticateTeamEnrollmentBroadcast(req, res)) return true;
  if (!(await authenticateNativePipelineChannel(req, res))) return false;
  if (!closed(res) && !getAuthenticatedRemoteChannel(req))
    res.status(401).json({ error: 'Authenticated encrypted endpoint channel required' });
  return true;
}
/** The single protected-data continuation: a verified endpoint channel or deny. */
export async function requireAuthenticatedRemoteChannel(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (getAuthenticatedRemoteChannel(req)) return continueAdmitted(req, res, next);
  const authTimingStartedAt = process.env.AGLIT_DEV_USER_DATA_PATH && req.method === 'GET' &&
    req.baseUrl === '/remote-access/api' && /^\/auth\/session\/?$/.test(req.path)
    ? performance.now() : undefined;
  if (await authenticateManagedDeviceChannel(req, res)) return continueAdmitted(req, res, next);
  await requireTwoFactorSession(req, res, (error) => {
    if (error) return next(error);
    if (authTimingStartedAt !== undefined && getAuthenticatedRemoteChannel(req) && !closed(res)) {
      res.append('Server-Timing', `device_session_admission;dur=${Math.round(performance.now() - authTimingStartedAt)}`);
    }
    continueAdmitted(req, res, next);
  });
}
