import { authenticateManagedDeviceChannel } from '../middleware/remote-channel-admission';
import type { RestrictedTeamRole } from '@aglit-ai/types';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { trackRemoteResponse } from '../services/remote/live-remote-responses';

type WorkerIdentityResult =
  | { ok: true; remoteUserEmail: string; restrictedTeamRole?: RestrictedTeamRole }
  | { ok: false };

export type RemoteWorkerIdentityVerifier = (
  req: Request,
  res: Response
) => WorkerIdentityResult;

export type VerifiedRemoteWorkerRequest = Request & {
  remoteWorkerUserEmail?: string;
  restrictedTeamRole?: RestrictedTeamRole;
};

export function getRestrictedTeamRole(req: Request): RestrictedTeamRole | undefined {
  return (req as VerifiedRemoteWorkerRequest).restrictedTeamRole;
}

export function getVerifiedRemoteWorkerEmail(req: Request): string | null {
  const email = (req as VerifiedRemoteWorkerRequest).remoteWorkerUserEmail;
  return typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null;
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
    if (await authenticateManagedDeviceChannel(req, res)) {
      if (!res.headersSent && !res.writableEnded && !res.destroyed) next();
      return;
    }
    const verified = verifyRequest(req, res);
    if (!verified.ok) {
      return;
    }

    const verifiedRequest = req as VerifiedRemoteWorkerRequest;
    verifiedRequest.remoteWorkerUserEmail = verified.remoteUserEmail;
    verifiedRequest.restrictedTeamRole = verified.restrictedTeamRole;
    // Account revocation (for example team removal) ends this response if it is still open.
    trackRemoteResponse(verified.remoteUserEmail, res);
    next();
  };
}
