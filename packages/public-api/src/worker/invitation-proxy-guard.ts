import { HTTPException } from 'hono/http-exception';
/** Code-owned capability, never serialized or accepted from request inputs. */
export const invitationProxyCapability = Symbol('approved invitation bootstrap');
export function assertInvitationProxyTarget(targetUrl: string, capability?: symbol) {
  let pathname = new URL(targetUrl).pathname;
  try {
    pathname = decodeURIComponent(decodeURIComponent(pathname));
  } catch {
    throw new HTTPException(400, { message: 'Invalid proxy path' });
  }
  if (
    /(^|\/)invitation-conversations(\/|$)/i.test(pathname) &&
    capability !== invitationProxyCapability
  )
    throw new HTTPException(403, { message: 'Private invitation route' });
}
