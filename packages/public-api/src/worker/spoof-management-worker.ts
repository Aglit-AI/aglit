import type { KVNamespace } from '@cloudflare/workers-types';
import { Hono, type Context, type Next } from 'hono';

import { UserInformationService } from '../core/services/user-information-service';
import { AuthorizationService } from '../services/authorization-service';
import {
  buildEphemeralImpersonationUser,
  hasAglitInternalAdminAccess,
  type AuthenticatedScopeUser,
} from '../services/company-scope-access-service';
import { createDefaultDenyAuthMiddleware } from './middleware/default-deny-auth-policy';
import type { DatadogLogsEnv } from '../core/datadog-logs';
import type { DatadogMetricsEnv } from '../core/datadog-metrics';
import type { User } from '@aglit-ai/types';

type AuthenticatedContextUser = AuthenticatedScopeUser;
type AuthContext = {
  actor: AuthenticatedContextUser;
  subject: AuthenticatedContextUser;
  isImpersonating: boolean;
  source: 'session' | 'oauth-token' | 'spoof-token';
};

type Variables = {
  userService: UserInformationService;
  authService: AuthorizationService;
  authenticatedUser?: AuthenticatedContextUser;
  authenticatedActor?: AuthenticatedContextUser;
  authContext?: AuthContext;
  sessionId?: string | null;
  sessionCsrfToken?: string | null;
};

interface Env extends DatadogMetricsEnv, DatadogLogsEnv {
  USER_REGISTRY: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_SESSIONS: KVNamespace;
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
}

type WorkerContext = Context<{ Bindings: Env; Variables: Variables }>;

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

app.use('*', async (c, next) => {
  c.set('userService', new UserInformationService(c.env.USER_REGISTRY, c.env.EMAIL_TO_USER_ID));
  c.set('authService', new AuthorizationService(c.env.USER_SESSIONS));
  await next();
});

const extractBearerToken = (c: WorkerContext): string | null => {
  const authHeader =
    c.req.header('x-aglit-authorization') ??
    c.req.header('Authorization') ??
    c.req.header('authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.substring(7).trim();
  return token || null;
};

const setAuthenticatedContext = (
  c: WorkerContext,
  authContext: AuthContext,
  session: { sessionId?: string | null; csrfToken?: string | null } = {}
) => {
  c.set('authenticatedActor', authContext.actor);
  c.set('authenticatedUser', authContext.subject);
  c.set('authContext', authContext);
  c.set('sessionId', session.sessionId ?? null);
  c.set('sessionCsrfToken', session.csrfToken ?? null);
};

const resolveStoredUserByEmail = async (
  userService: UserInformationService,
  email: string,
  fallbackId?: string
): Promise<AuthenticatedContextUser> => {
  const existing = await userService.getUserByEmail(email).catch(() => null);
  if (existing) {
    return {
      id: existing.id,
      userId: existing.userId || existing.id,
      email: existing.email,
      firstName: existing.firstName || '',
      lastName: existing.lastName || '',
      picture: existing.picture,
    };
  }
  return {
    id: fallbackId || email,
    userId: fallbackId || email,
    email,
    firstName: '',
    lastName: '',
  };
};

const requireAuth = async (c: WorkerContext, next: Next) => {
  if (c.get('authenticatedUser')) {
    await next();
    return;
  }

  const authService = c.get('authService') as AuthorizationService;
  const userService = c.get('userService') as UserInformationService;

  const bearerToken = extractBearerToken(c);
  const hasBearerToken = Boolean(bearerToken);

  if (bearerToken?.startsWith('aglit_spoof_')) {
    const spoofRecord = await authService.validateSpoofToken(bearerToken);
    if (!spoofRecord) {
      return c.json({ error: 'Unauthorized', message: 'Invalid or expired spoof token' }, 401);
    }

    const actor = await resolveStoredUserByEmail(
      userService,
      spoofRecord.actorEmail,
      spoofRecord.actorUserId
    );
    const subject =
      (await resolveStoredUserByEmail(
        userService,
        spoofRecord.subjectEmail,
        spoofRecord.subjectUserId
      ).catch(() => null)) ??
      ({
        id: spoofRecord.subjectUserId,
        userId: spoofRecord.subjectUserId,
        email: spoofRecord.subjectEmail,
        firstName: spoofRecord.subjectFirstName || '',
        lastName: spoofRecord.subjectLastName || '',
        picture: spoofRecord.subjectPicture,
      } satisfies AuthenticatedContextUser);

    setAuthenticatedContext(c, {
      actor,
      subject,
      isImpersonating: true,
      source: 'spoof-token',
    });
    await next();
    return;
  }

  const cookieHeader = c.req.header('Cookie') ?? c.req.header('cookie') ?? null;
  const sessionId = authService.extractSessionFromCookie(cookieHeader);
  if (sessionId && !hasBearerToken) {
    const session = await authService.validateSession(sessionId);
    if (session) {
      if (!SAFE_HTTP_METHODS.has(c.req.method.toUpperCase())) {
        const headerToken = c.req.header('X-AGLIT-CSRF') ?? c.req.header('x-aglit-csrf') ?? '';
        if (!authService.validateCsrfToken(session.csrfToken, headerToken)) {
          return c.json({ error: 'Forbidden', message: 'Invalid CSRF token' }, 403);
        }
      }

      let userProfile: User | null = null;
      try {
        const { user } = await userService.getUser(session.userId);
        userProfile = user;
      } catch {}

      const authenticatedUser = {
        id: session.userId,
        userId: userProfile?.userId ?? session.userId,
        email: session.email,
        firstName: userProfile?.firstName ?? '',
        lastName: userProfile?.lastName ?? '',
        picture: userProfile?.picture,
      } satisfies AuthenticatedContextUser;
      setAuthenticatedContext(
        c,
        {
          actor: authenticatedUser,
          subject: authenticatedUser,
          isImpersonating: false,
          source: 'session',
        },
        { sessionId, csrfToken: session.csrfToken }
      );

      await next();
      return;
    }
  }

  if (!bearerToken) {
    return c.json(
      {
        error: 'Unauthorized',
        message:
          'Missing authentication. Provide session cookie or Authorization: Bearer <google_access_token> header.',
      },
      401
    );
  }

  const googleUserInfo = await authService.verifyGoogleToken(bearerToken);
  if (!googleUserInfo) {
    return c.json(
      { error: 'Unauthorized', message: 'Invalid or expired Google access token' },
      401
    );
  }

  const existing = await userService.getUserByEmail(googleUserInfo.email).catch(() => null);
  const authenticatedUser = {
    id: existing?.id ?? `google_${googleUserInfo.id}`,
    userId: existing?.userId || existing?.id || `google_${googleUserInfo.id}`,
    email: googleUserInfo.email,
    firstName: googleUserInfo.given_name || '',
    lastName: googleUserInfo.family_name || '',
    picture: googleUserInfo.picture,
  } satisfies AuthenticatedContextUser;

  setAuthenticatedContext(c, {
    actor: authenticatedUser,
    subject: authenticatedUser,
    isImpersonating: false,
    source: 'oauth-token',
  });
  await next();
};

app.use('*', createDefaultDenyAuthMiddleware([], requireAuth));

app.get('/current', requireAuth, async c => {
  const authContext = c.get('authContext') as AuthContext | undefined;
  if (!authContext?.isImpersonating) {
    return c.json({ success: true, active: false });
  }
  return c.json({
    success: true,
    active: true,
    actor: {
      userId: authContext.actor.userId,
      email: authContext.actor.email,
    },
    subject: {
      userId: authContext.subject.userId,
      email: authContext.subject.email,
      firstName: authContext.subject.firstName,
      lastName: authContext.subject.lastName,
      picture: authContext.subject.picture,
    },
  });
});

app.post('/current', requireAuth, async c => {
  const authService = c.get('authService') as AuthorizationService;
  const userService = c.get('userService') as UserInformationService;
  const authContext = c.get('authContext') as AuthContext | undefined;

  if (!authContext) {
    return c.json({ success: false, error: 'Authentication required.' }, 401);
  }
  if (authContext.isImpersonating || authContext.source === 'spoof-token') {
    return c.json(
      { success: false, error: 'Spoof tokens cannot mint additional spoof tokens.' },
      403
    );
  }
  if (!authContext.actor?.email || !hasAglitInternalAdminAccess(authContext.actor.email)) {
    return c.json({ success: false, error: 'Spoofing is restricted to allen@aglit.ai.' }, 403);
  }

  const body = (await c.req
    .json<{ targetEmail?: string }>()
    .catch(() => ({ targetEmail: undefined }))) as {
    targetEmail?: string;
  };
  const targetEmail =
    typeof body.targetEmail === 'string' ? body.targetEmail.trim().toLowerCase() : '';
  if (!targetEmail || !targetEmail.includes('@')) {
    return c.json({ success: false, error: 'Valid targetEmail is required.' }, 400);
  }

  const targetUser = await userService.getUserByEmail(targetEmail).catch(() => null);
  const subject = targetUser
    ? ({
        id: targetUser.id,
        userId: targetUser.userId || targetUser.id,
        email: targetUser.email,
        firstName: targetUser.firstName || '',
        lastName: targetUser.lastName || '',
        picture: targetUser.picture,
      } satisfies AuthenticatedContextUser)
    : await buildEphemeralImpersonationUser(targetEmail);

  const actorSessionId =
    c.get('sessionId') ??
    (
      await authService.createSession({
        id: authContext.actor.id,
        userId: authContext.actor.userId,
        email: authContext.actor.email,
        firstName: authContext.actor.firstName,
        lastName: authContext.actor.lastName,
        picture: authContext.actor.picture,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        planExpirationDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).getTime(),
      } as User)
    ).sessionId;

  const { token, record } = await authService.createSpoofToken({
    actorUserId: authContext.actor.userId || authContext.actor.id,
    actorEmail: authContext.actor.email,
    actorSessionId,
    subjectUserId: subject.userId || subject.id,
    subjectEmail: subject.email,
    subjectFirstName: subject.firstName,
    subjectLastName: subject.lastName,
    subjectPicture: subject.picture,
  });

  return c.json({
    success: true,
    spoofToken: token,
    expiresAt: record.expiresAt,
    active: true,
    actor: {
      userId: authContext.actor.userId,
      email: authContext.actor.email,
    },
    subject: {
      userId: subject.userId,
      email: subject.email,
      firstName: subject.firstName,
      lastName: subject.lastName,
      picture: subject.picture,
    },
  });
});

app.delete('/current', requireAuth, async c => {
  const authService = c.get('authService') as AuthorizationService;
  const bearerToken = extractBearerToken(c);
  if (bearerToken?.startsWith('aglit_spoof_')) {
    await authService.invalidateSpoofToken(bearerToken);
  }
  return c.json({ success: true, active: false });
});

export default app;
