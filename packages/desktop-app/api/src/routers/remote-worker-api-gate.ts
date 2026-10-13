import { authenticateManagedDeviceChannel } from '../middleware/remote-channel-admission';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

type WorkerIdentityResult =
  | { ok: true; remoteUserEmail: string }
  | { ok: false };

export type RemoteWorkerIdentityVerifier = (
  req: Request,
  res: Response
) => WorkerIdentityResult;

export type VerifiedRemoteWorkerRequest = Request & {
  remoteWorkerUserEmail?: string;
};

export function getVerifiedRemoteWorkerEmail(req: Request): string | null {
  const email = (req as VerifiedRemoteWorkerRequest).remoteWorkerUserEmail;
  return typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null;
}

export function isPublicRemoteHealthProbe(req: Pick<Request, 'method' | 'path'>): boolean {
  return (
    (req.method === 'GET' || req.method === 'HEAD') &&
    (req.path === '/health' || req.path === '/remote-access/api/health')
  );
}

/**
 * Gates the canonical device remote API. In particular, this deliberately does
 * not trust Host or forwarding headers to identify a local request: those
 * headers can be supplied by a client reaching a public tunnel.
 */
export function createRemoteWorkerApiGate(
  verifyRequest: RemoteWorkerIdentityVerifier
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (isPublicRemoteHealthProbe(req)) {
      next();
      return;
    }

    if (await authenticateManagedDeviceChannel(req, res)) {
      if (!res.headersSent && !res.writableEnded && !res.destroyed) next();
      return;
    }
    const verified = verifyRequest(req, res);
    if (!verified.ok) {
      return;
    }

    (req as VerifiedRemoteWorkerRequest).remoteWorkerUserEmail = verified.remoteUserEmail;
    next();
  };
}
