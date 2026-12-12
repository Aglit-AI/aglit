import type { SessionContext } from '@aglit-ai/types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { Request } from 'express';

import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { VerifiedSquadCreationScope } from '../services/chat/session-init-service';
import { verifyRemoteWorkerIdentity } from '../utils/remote-worker-identity';

/** Only the authenticated middleware's request principal can confer human credential scope.
 * Body metadata, passive identity headers and employee delegation claims are not principals.
 * Local/public requests without a human principal remain metadata-free.
 */
export const readAuthenticatedInitRemoteAuth = (
  req: object
): SessionContext['remoteAuth'] | undefined => {
  const email = (req as Pick<RemoteAccessRequest, 'remoteUser'>).remoteUser?.email;
  if (typeof email !== 'string' || !email.trim()) return undefined;
  return { authMode: 'email', userEmail: email.trim().toLowerCase() };
};

export function readVerifiedSquadCreationScope(req: Request): VerifiedSquadCreationScope | null | undefined {
  const encoded = req.headers['x-aglit-worker-squad-scope'];
  if (encoded === undefined && req.query.squadTeamId === undefined) return undefined;
  if (typeof encoded !== 'string' || encoded.length > 2048 || req.method !== 'POST') return null;

  const automatic = req.query.squadAuto === '1' && req.query.squadTeamId === undefined;
  if (req.body?.forkSessionId || req.body?.projectOncallId || (automatic && req.body?.userInitiated !== true)) return null;
  const email = readAuthenticatedInitRemoteAuth(req)?.userEmail;
  if (!email) return null;
  const verification = verifyRemoteWorkerIdentity(req, { email, userId: null, authMode: 'email' });
  if (!verification.ok || verification.claims.squadScope !== encoded) return null;

  try {
    const scope: unknown = JSON.parse(decodeURIComponent(encoded));
    if (!scope || typeof scope !== 'object') return null;
    const { companyId, teamId, deviceId, ownerUserId, ownerEmail, sessionId, proof } = scope as Record<string, unknown>;
    if (typeof companyId !== 'string' || !companyId || typeof teamId !== 'string' || !teamId ||
        typeof deviceId !== 'string' || !deviceId || deviceId !== getLocalSessionDeviceId() ||
        typeof ownerUserId !== 'string' || !ownerUserId || ownerEmail !== email || (!automatic && teamId !== req.query.squadTeamId) ||
        typeof sessionId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(sessionId) ||
        typeof proof !== 'string' || !/^[A-Za-z0-9_-]{342,1024}$/.test(proof)) return null;
    return { companyId, teamId, deviceId, ownerUserId, ownerEmail, sessionId, proof };
  } catch {
    return null;
  }
}
