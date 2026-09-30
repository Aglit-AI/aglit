import { Router, type NextFunction, type Request, type Response } from 'express';
import { oauthAuth, type AuthenticatedRequest } from '../middleware/oauth-auth-middleware';
import { requireLocalSdkHttpAuthorization } from '../middleware/local-sdk-http-authorization';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';

export type LocalModelProvider = 'codex' | 'grok';

export interface LocalModelAccountReference {
  id: string;
  provider: LocalModelProvider;
  models: string[];
}

export interface ProtectedLocalAccountVault {
  list(ownerId: string): LocalModelAccountReference[];
  enroll(ownerId: string, provider: LocalModelProvider, credential: Buffer): LocalModelAccountReference;
}

export interface LocalProviderLoginSessions {
  consume(ownerId: string, provider: LocalModelProvider, loginSessionId: string): Promise<Buffer>;
}

export class LocalProviderLoginOwnershipError extends Error {}

export interface LocalModelAccountsRouterDependencies {
  storageManager: FileStorageManager;
  vault: ProtectedLocalAccountVault;
  logins: LocalProviderLoginSessions;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const authenticatedOwner = (request: AuthenticatedRequest): string | null => {
  const session = request.userSession;
  const ownerId = session?.user.id;
  return session?.session.isActive && ownerId && ownerId === request.userId ? ownerId : null;
};

const publicReference = (account: LocalModelAccountReference): LocalModelAccountReference => {
  if (
    !account || !uuidPattern.test(account.id) ||
    (account.provider !== 'codex' && account.provider !== 'grok') ||
    !Array.isArray(account.models) ||
    !account.models.every(model => typeof model === 'string' && model.length > 0)
  ) {
    throw new Error('Invalid protected account reference');
  }
  return { id: account.id, provider: account.provider, models: [...account.models] };
};

export function createLocalModelAccountsRouter({
  storageManager,
  vault,
  logins,
}: LocalModelAccountsRouterDependencies): Router {
  const router = Router();
  const consumedLoginIds = new Set<string>();
  router.use((request: Request, response: Response, next: NextFunction) => {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress || '')) {
      return response.status(403).json({ error: 'Local host required' });
    }
    next();
  });
  router.use(standardRateLimit, requireLocalSdkHttpAuthorization, oauthAuth(storageManager, false));

  router.get('/', (request: AuthenticatedRequest, response: Response) => {
    const ownerId = authenticatedOwner(request);
    if (!ownerId) return response.status(401).json({ error: 'Unauthorized' });
    try {
      return response.json({ accounts: vault.list(ownerId).map(publicReference) });
    } catch {
      return response.status(503).json({ error: 'Protected account storage unavailable' });
    }
  });

  router.post('/', async (request: AuthenticatedRequest, response: Response) => {
    const ownerId = authenticatedOwner(request);
    if (!ownerId) return response.status(401).json({ error: 'Unauthorized' });
    const body: unknown = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return response.status(400).json({ error: 'Invalid enrollment' });
    }
    const fields = body as Record<string, unknown>;
    if (
      Object.keys(fields).length !== 2 ||
      (fields.provider !== 'codex' && fields.provider !== 'grok') ||
      typeof fields.loginSessionId !== 'string' ||
      !uuidPattern.test(fields.loginSessionId)
    ) {
      return response.status(400).json({ error: 'Invalid enrollment' });
    }
    if (consumedLoginIds.has(fields.loginSessionId)) {
      return response.status(403).json({ error: 'Provider login unavailable' });
    }
    consumedLoginIds.add(fields.loginSessionId);

    let credential: Buffer | undefined;
    try {
      credential = await logins.consume(ownerId, fields.provider, fields.loginSessionId);
      if (!Buffer.isBuffer(credential) || credential.length === 0) {
        return response.status(503).json({ error: 'Provider login unavailable' });
      }
      const account = vault.enroll(ownerId, fields.provider, credential);
      return response.json(publicReference(account));
    } catch (error) {
      if (error instanceof LocalProviderLoginOwnershipError) {
        return response.status(403).json({ error: 'Provider login unavailable' });
      }
      return response.status(503).json({ error: 'Protected account storage unavailable' });
    } finally {
      credential?.fill(0);
    }
  });

  return router;
}