import type { Context } from 'hono';
import { isStoreReviewer } from './review-login-accounts';
import type { SessionPrincipal } from '../services/authorization-service';

export function hasHumanAccountSession(c: Context): boolean {
  const auth = c.get('authContext') as {
    source?: string; principal?: SessionPrincipal; isImpersonating?: boolean;
  } | undefined;
  // A signed-in person is enough. Only a computer's own session, which the agents on that
  // computer share, must confirm; older person sessions carry no principal at all.
  return auth?.source === 'session' && typeof auth.principal !== 'object' && auth.isImpersonating === false;
}

export function authorizeHumanTeamAction(c: Context): Response | undefined {
  if (!getTeamManagementActor(c) || !hasHumanAccountSession(c)) {
    return c.json({
      error: 'Confirm it’s you to manage teams.',
      code: 'human_team_session_required',
    }, 403);
  }
}

export function isTeamManagementRequest(_url: URL, path: string): boolean {
  return ['/api/team/computer-transfer', '/api/team/owner', '/api/team/access', '/api/team/membership', '/api/team/retire', '/api/team/setup', '/api/team/enrollment', '/api/team/account-pool', '/api/team/sessions', '/api/team/squads'].includes(path.replace(/\/$/, ''));
}
type TeamManagementActor = { userId: string; email: string };
/** Reads only server-verified human auth context; request emails, roles and headers are not identities. */
export function getTeamManagementActor(c: Context): TeamManagementActor | undefined {
  const auth = c.get('authContext') as {
    actor?: { id?: string; email?: string };
    subject?: { id?: string; email?: string };
    source?: string;
    isImpersonating?: boolean;
  } | undefined;
  if (!auth || auth.isImpersonating !== false || !['session', 'oauth-token'].includes(auth.source ?? '') ||
      !auth.actor?.id || !auth.actor.email || auth.actor.id !== auth.subject?.id ||
      auth.actor.email.trim().toLowerCase() !== auth.subject?.email?.trim().toLowerCase()) return;
  const email = auth.actor.email.trim().toLowerCase();
  if (isStoreReviewer(c.env, email)) return;
  return { userId: (c.get('authenticatedUser') as { registeredUserId?: string } | undefined)?.registeredUserId || auth.actor.id, email };
}
/** Must run after consolidated requireAuth; a role, host or claimed email never authenticates a user. */
export function authorizeTeamManagementActor(c: Context): Response | undefined {
  const auth = c.get('authContext') as { actor?: { email?: string }; source?: string; isImpersonating?: boolean } | undefined;
  if (!auth) return c.json({ error: 'Human authentication required' }, 401);
  if (!getTeamManagementActor(c))
    return c.json({ error: 'Use your own signed-in account to manage teams' }, 403);
}
