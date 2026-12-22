import { HTTPException } from 'hono/http-exception';
/** Remote requests never reach a computer's private invitation route. */
export function assertInvitationProxyTarget(targetUrl: string) {
  let pathname = new URL(targetUrl).pathname;
  try {
    pathname = decodeURIComponent(decodeURIComponent(pathname));
  } catch {
    throw new HTTPException(400, { message: 'Invalid proxy path' });
  }
  if (/(^|\/)invitation-conversations(\/|$)/i.test(pathname))
    throw new HTTPException(403, { message: 'Private invitation route' });
}
