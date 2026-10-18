import type { Context } from 'hono';

export function isTeamManagementRequest(url: URL, path: string): boolean {
  return url.hostname === 'team.aglit.ai' || path === '/team' || path === '/team/login' || path === '/api/team/access';
}
export function isTeamManagementPage(url: URL, path: string): boolean {
  return path === '/team' || url.hostname === 'team.aglit.ai' && ['/', '/access'].includes(path);
}
/** Must run after consolidated requireAuth; a role, host or claimed email never authenticates a user. */
export function authorizeTeamManagementActor(c: Context): Response | undefined {
  const auth = c.get('authContext') as { actor?: { email?: string }; source?: string; isImpersonating?: boolean } | undefined;
  if (!auth) return c.json({ error: 'Human authentication required' }, 401);
  if (auth.isImpersonating || !['session', 'oauth-token'].includes(auth.source ?? '') || !auth.actor?.email)
    return c.json({ error: 'Use your own signed-in account to manage teams' }, 403);
}
