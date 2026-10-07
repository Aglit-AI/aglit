import type { SessionContext } from '@aglit-ai/types';

import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';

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
