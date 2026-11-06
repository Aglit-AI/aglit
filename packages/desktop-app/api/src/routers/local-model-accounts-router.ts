import { Router, type NextFunction, type Request, type Response } from 'express';
import { oauthAuth, type AuthenticatedRequest } from '../middleware/oauth-auth-middleware';
import { requireLocalSdkHttpAuthorization } from '../middleware/local-sdk-http-authorization';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { customerHostPrincipal } from '../services/user/customer-host-owner';
import { LocalHostTargetError } from '../standalone/local-host-shell-target';

export type LocalModelProvider = import('../../../../host-setup-shared/src/native/local-account-vault').LocalAccountProvider;

export interface LocalModelAccountReference {
  id: string;
  provider: LocalModelProvider;
  models: string[];
}
export type LocalModelAccountView = LocalModelAccountReference & { label: string };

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

export const publicLocalModelAccountReference = (account: LocalModelAccountReference): LocalModelAccountView => {
  if (
    !account || !uuidPattern.test(account.id) ||
    (account.provider !== 'codex' && account.provider !== 'grok' && account.provider !== 'gemini' && account.provider !== 'claude' && account.provider !== 'muse' && account.provider !== 'antigravity') ||
    !Array.isArray(account.models) ||
    !account.models.every(model => typeof model === 'string' && model.length > 0)
  ) {
    throw new Error('Invalid protected account reference');
  }
  return { id: account.id, provider: account.provider, models: account.provider === 'gemini' ? [] : [...account.models],
    label: account.provider === 'codex' ? 'Codex account' : account.provider === 'claude' ? 'Claude Code account' : account.provider === 'gemini' ? 'Retired Gemini account' : account.provider === 'muse' ? 'Muse account' : account.provider === 'antigravity' ? 'Antigravity account' : 'Grok account' };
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

  router.get('/', async (request: AuthenticatedRequest, response: Response) => {
    try {
      const owner = await customerHostPrincipal(storageManager, request);
      return response.json({ owner: { id: owner.ownerId, email: owner.ownerEmail },
        accounts: vault.list(owner.ownerId).map(publicLocalModelAccountReference) });
    } catch (error) {
      if (error instanceof LocalHostTargetError)
        return response.status(error.status).json({ error: error.message });
      return response.status(503).json({ error: 'Protected account storage unavailable' });
    }
  });

  router.post('/', async (request: AuthenticatedRequest, response: Response) => {
    let owner: Awaited<ReturnType<typeof customerHostPrincipal>>;
    try { owner = await customerHostPrincipal(storageManager, request); }
    catch (error) {
      if (error instanceof LocalHostTargetError)
        return response.status(error.status).json({ error: error.message });
      return response.status(503).json({ error: 'Protected account storage unavailable' });
    }
    const ownerId = owner.ownerId;
    const body: unknown = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return response.status(400).json({ error: 'Invalid enrollment' });
    }
    const fields = body as Record<string, unknown>;
    if (fields.provider === 'gemini') {
      return response.status(410).json({ error: 'Gemini CLI is retired' });
    }
    if (
      Object.keys(fields).length !== 2 ||
      (fields.provider !== 'codex' && fields.provider !== 'grok' && fields.provider !== 'claude') ||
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
      const current = await customerHostPrincipal(storageManager, request);
      if (current.oauthSessionId !== owner.oauthSessionId || current.ownerId !== ownerId)
        throw new LocalProviderLoginOwnershipError();
      const account = vault.enroll(ownerId, fields.provider, credential);
      return response.json(publicLocalModelAccountReference(account));
    } catch (error) {
      if (error instanceof LocalHostTargetError)
        return response.status(error.status).json({ error: error.message });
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
