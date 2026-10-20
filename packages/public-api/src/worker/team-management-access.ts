import type { Context } from 'hono';
import { hasTeamDirectoryMonitoringPermission } from './team-directory-permissions';

export function isTeamManagementRequest(url: URL, path: string): boolean {
  return url.hostname === 'teams.aglit.ai' || path === '/team' || path === '/team/login' || path === '/api/team/access';
}
export function isTeamManagementPage(url: URL, path: string): boolean {
  return path === '/team' || url.hostname === 'teams.aglit.ai' && ['/', '/access'].includes(path);
}
type TeamManagementActor = { email: string; canMonitorAllTeams: boolean };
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
  return { email, canMonitorAllTeams: hasTeamDirectoryMonitoringPermission(email) };
}
/** Must run after consolidated requireAuth; a role, host or claimed email never authenticates a user. */
export function authorizeTeamManagementActor(c: Context): Response | undefined {
  const auth = c.get('authContext') as { actor?: { email?: string }; source?: string; isImpersonating?: boolean } | undefined;
  if (!auth) return c.json({ error: 'Human authentication required' }, 401);
  if (!getTeamManagementActor(c))
    return c.json({ error: 'Use your own signed-in account to manage teams' }, 403);
}
