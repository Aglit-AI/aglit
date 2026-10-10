import type { AuthenticatedRequest } from '../../middleware/oauth-auth-middleware';
import type { FileStorageManager } from '../core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../core/oauth-storage-schema';
import { LocalHostTargetError } from '../../standalone/local-host-shell-target';
import type { CustomerHostPrincipal } from './customer-host-session-service';

/** Re-resolve the exact persisted login. A remote worker email or claimed ID is insufficient. */
export async function readCustomerHostOwner(
  storage: FileStorageManager,
  principal: CustomerHostPrincipal
) {
  const store = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
  const current = Object.values(store?.userSessions ?? {}).find(
    s => s.sessionId === principal.oauthSessionId
  );
  const now = Date.now();
  if (
    !current ||
    !current.session.isActive ||
    !current.tokens.accessToken ||
    store?.activeSessionIndex[current.user.email] !== current.sessionId ||
    current.user.id !== principal.ownerId ||
    current.user.email?.toLowerCase() !== principal.ownerEmail ||
    !Number.isFinite(Date.parse(current.tokens.expiresAt)) ||
    Date.parse(current.tokens.expiresAt) <= now ||
    !Number.isFinite(Date.parse(current.session.expiresAt)) ||
    Date.parse(current.session.expiresAt) <= now
  )
    throw new LocalHostTargetError(401, 'persisted_customer_owner_required');
  return current;
}
export async function customerHostPrincipal(
  storage: FileStorageManager,
  req: AuthenticatedRequest
): Promise<CustomerHostPrincipal> {
  if (
    !req.userSession ||
    !req.userId ||
    !req.userEmail ||
    req.userSession.user.id !== req.userId ||
    req.userSession.user.email?.toLowerCase() !== req.userEmail.toLowerCase()
  )
    throw new LocalHostTargetError(401, 'persisted_customer_owner_required');
  const principal = {
    ownerId: req.userId,
    ownerEmail: req.userEmail.toLowerCase(),
    oauthSessionId: req.userSession.sessionId,
  };
  const current = await readCustomerHostOwner(storage, principal);
  if (current.tokens.accessToken !== req.userSession.tokens.accessToken)
    throw new LocalHostTargetError(401, 'customer_login_changed');
  return principal;
}
