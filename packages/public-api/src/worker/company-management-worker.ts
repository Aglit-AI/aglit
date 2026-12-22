/**
 * Public API - account authentication for `/api/companies`, the team access routes,
 * and the company directory routes that the team extension (ee/) serves.
 */

import { accountPasskeyPolicy } from '../services/passkey-service';
import { Hono, type Context, type Next } from 'hono';

import { UserInformationService } from '../core/services/user-information-service';
import {
  AuthorizationService,
  createAuthorizationService,
  PUBLIC_API_REMOTE_AUTH_SESSION_HEADER,
} from '../services/authorization-service';
import type { AuthenticatedScopeUser } from '../services/company-scope-access-service';
import teamAccessApp from './team-access-worker';
import type { TeamAccessEnv } from './team-access-state';
import type { GmailSendEnv } from './gmail-send-service';
import { createDefaultDenyAuthMiddleware } from './middleware/default-deny-auth-policy';
import { mountTeamRoutes } from './team-extension';

import type { KVNamespace } from '@cloudflare/workers-types';

type AuthenticatedContextUser = AuthenticatedScopeUser;
type AuthContext = {
  actor: AuthenticatedContextUser;
  subject: AuthenticatedContextUser;
  isImpersonating: boolean;
  source: 'oauth-token';
};

type Variables = {
  userService: UserInformationService;
  authService: AuthorizationService;
  authenticatedUser?: AuthenticatedContextUser;
  authenticatedActor?: AuthenticatedContextUser;
  managedDeviceAuth?: { deviceId: string };
  authContext?: AuthContext;
};

interface Env extends TeamAccessEnv, GmailSendEnv {
  USER_REGISTRY: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_SESSIONS: KVNamespace;
  PASSKEY_STATE?: import('@cloudflare/workers-types').DurableObjectNamespace;
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  SESSION_HMAC_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
}

type WorkerContext = {
  Bindings: Env;
  Variables: Variables;
};

const app = new Hono<WorkerContext>();

// Service initialization middleware
app.use('*', async (c, next) => {
  c.set('userService', new UserInformationService(c.env.USER_REGISTRY, c.env.EMAIL_TO_USER_ID));
  c.set('authService', createAuthorizationService(c.env));
  await next();
});

const requireAuth = async (c: Context<WorkerContext>, next: Next) => {
  if (c.get('authenticatedUser')) {
    await next();
    return;
  }

  const authHeader = c.req.header('Authorization') ?? c.req.header('authorization');
  const cookieHeader = c.req.header('Cookie') ?? c.req.header('cookie') ?? '';
  const parseCookieValue = (name: string): string | null => {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${escapedName}=([^;]*)`));
    if (!match) {
      return null;
    }
    try {
      const decoded = decodeURIComponent(match[1]).trim();
      return decoded.length > 0 ? decoded : null;
    } catch {
      const trimmed = match[1].trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  };

  const bearerFromHeader =
    authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
  const accessToken =
    bearerFromHeader ||
    parseCookieValue('aglit_access_token') ||
    '';
  if (!accessToken) {
    return c.json({ success: false, error: 'Unauthorized' }, 401);
  }

  const authService = c.get('authService') as AuthorizationService;
  const userService = c.get('userService') as UserInformationService;

  const googleUserInfo = await authService.verifyGoogleApiAccessToken(accessToken);
  if (!googleUserInfo?.email) {
    return c.json({ success: false, error: 'Invalid or expired access token' }, 401);
  }

  const policy = await accountPasskeyPolicy(c.env, googleUserInfo.email);
  if (policy.enabled)
    return c.json({ success: false, error: 'Passkey verification required. Sign in to Aglit again.' }, 401);
  const existingUser = await userService.getUserByEmail(googleUserInfo.email);
  if (!existingUser) {
    return c.json({ success: false, error: 'User account not found' }, 404);
  }
  const linkedGoogleAccount = googleUserInfo.verified_email && googleUserInfo.id && c.env.PASSKEY_STATE
    ? await userService.getUserByOAuthSubject('google', googleUserInfo.id)
    : null;
  const linkedAccountRevoked = linkedGoogleAccount && linkedGoogleAccount.email.toLowerCase() !== existingUser.email.toLowerCase() &&
    (await accountPasskeyPolicy(c.env, linkedGoogleAccount.email)).sessionAllowed === false;
  if (policy.sessionAllowed === false || linkedAccountRevoked) {
    const sessionToken = c.req.header(PUBLIC_API_REMOTE_AUTH_SESSION_HEADER) || authService.extractSessionFromCookie(cookieHeader);
    const session = sessionToken ? await authService.validateSession(sessionToken, { throwOnUnavailable: true }) : null;
    if (!session || session.userId !== existingUser.id || session.email.toLowerCase() !== existingUser.email.toLowerCase() ||
        (linkedAccountRevoked && session.userId !== linkedGoogleAccount.id)) {
      return c.json({ success: false, error: 'Sign in again to establish an account session.', code: 'account_session_required' }, 401);
    }
  }

  const authenticatedUser = {
    id: existingUser.id,
    userId: existingUser.userId || existingUser.id,
    email: googleUserInfo.email,
    firstName: googleUserInfo.given_name || '',
    lastName: googleUserInfo.family_name || '',
    picture: googleUserInfo.picture,
  } satisfies AuthenticatedContextUser;
  c.set('authenticatedActor', authenticatedUser);
  c.set('authenticatedUser', authenticatedUser);
  c.set('authContext', {
    actor: authenticatedUser,
    subject: authenticatedUser,
    isImpersonating: false,
    source: 'oauth-token',
  });

  await next();
};

app.use('*', createDefaultDenyAuthMiddleware([], requireAuth));
app.route('/', teamAccessApp);

mountTeamRoutes(app, 'companies', {
  // Every signed-in desktop asks for this. One person has no company roles.
  'GET /me/roles': { success: true, roles: [], companies: [] },
  'GET /members': null,
  'GET /join-options': null,
  'GET /join-requests': null,
  'GET /join-requests/pending': null,
  'POST /join-requests': null,
  'POST /join-requests/:requestId/approve': null,
  'POST /join-requests/:requestId/reject': null,
  'POST /memberships': null,
  'POST /aglits/proposals': null,
  'GET /aglits/proposals': null,
  'POST /aglits/proposals/:proposalId/approve': null,
  'POST /aglits/proposals/:proposalId/reject': null,
});

export default app;
