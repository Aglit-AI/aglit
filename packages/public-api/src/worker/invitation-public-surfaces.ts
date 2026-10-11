import { Hono } from 'hono';

type AssetBinding = { fetch(request: Request): Promise<Response> | Response };
/** Exact public document/assets only. Invitations and acceptance still require user auth. */
export const invitationPublicSurfaces = new Hono<{ Bindings: { ASSETS?: AssetBinding } }>();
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
invitationPublicSurfaces.on(['GET', 'HEAD'], '/invitations/:teamId', c => {
  if (!/^[a-z0-9-]{1,80}$/.test(c.req.param('teamId')) || !c.env.ASSETS) return notFound();
  const url = new URL(c.req.url);
  url.pathname = '/';
  url.search = '';
  return c.env.ASSETS.fetch(new Request(url, c.req.raw));
});
