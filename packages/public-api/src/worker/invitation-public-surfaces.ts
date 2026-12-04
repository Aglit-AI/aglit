import { Hono } from 'hono';
import { loadStaticChatTemplate } from './remote-access/static-shell';
import type { RemoteChatEnv } from './remote-access/contracts';
import { isTeamInvitationId } from '@aglit-ai/types';

/** Exact public document/assets only. Invitations and acceptance still require user auth. */
export const invitationPublicSurfaces = new Hono<{ Bindings: RemoteChatEnv }>();
const notFound = () => Response.json({ error: 'Not Found' }, { status: 404 });
for (const pathname of ['/.well-known/apple-app-site-association', '/.well-known/assetlinks.json']) {
  invitationPublicSurfaces.on(['GET', 'HEAD'], pathname, async c => {
    if (!c.env.ASSETS) return notFound();
    const response = await c.env.ASSETS.fetch(c.req.raw);
    // Workers Assets can fall back to the SPA for a missing file. Never return that as association data.
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return notFound();
    return response;
  });
}
invitationPublicSurfaces.on(['GET', 'HEAD'], '/invitations/:teamId', async c => {
  if (!isTeamInvitationId(c.req.param('teamId'))) return notFound();
  // Public application code only. Invitation details and acceptance stay on
  // authenticated user-global APIs; never bootstrap an employee from this link.
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.html(await loadStaticChatTemplate(c.env, {
    allowViteDev: c.env.ENVIRONMENT === 'development',
  }));
});
