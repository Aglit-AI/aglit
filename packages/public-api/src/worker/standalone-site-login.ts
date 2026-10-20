import type { Context } from 'hono';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import { managementSignInDocument } from '@aglit-ai/shared-ui/management';

export function isStandaloneEmailLoginRequest(url: URL, method: string) {
  return ['pipelines.aglit.ai','teams.aglit.ai'].includes(url.hostname) && method==='POST' &&
    ['/auth/email/request-code','/auth/email/verify-code'].includes(url.pathname);
}

/** Static sign-in only; existing auth handlers and role checks retain authority. */
export function renderStandaloneSignIn(c: Context, title: 'Pipelines' | 'Teams', returnPath: string) {
  const target=new URL(returnPath,new URL(c.req.url).origin);
  if(target.origin!==new URL(c.req.url).origin||!returnPath.startsWith('/')||returnPath.startsWith('//')||target.search||target.hash)throw Error('Same-origin sign-in return required');
  const nonce=crypto.randomUUID();
  c.header('Cache-Control','private, no-store');
  c.header('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
  const route=(key:'/auth/email/request-code'|'/auth/email/verify-code')=>{
    const spec=GENERATED_PUBLIC_API_ROUTE_SPECS[key];return spec.pathTemplate;
  };
  return c.html(managementSignInDocument(nonce,{title,returnPath:target.pathname, favicon: title === 'Pipelines' ? 'pipelines' : 'teams',
    requestCodePath:route('/auth/email/request-code'),verifyCodePath:route('/auth/email/verify-code')}),200);
}
