import { getAppBaseUrl } from './remote-access/http-security';
import type { Context } from 'hono';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import { managementSignInDocument } from '@aglit-ai/shared-ui/management';

export function isStandaloneEmailLoginRequest(url: URL, method: string) {
  return ['pipelines.aglit.ai','sites.aglit.ai'].includes(url.hostname) && method==='POST' &&
    ['/auth/email/request-code','/auth/email/verify-code'].includes(url.pathname);
}

/** Static sign-in only; existing auth handlers and role checks retain authority. */
export function renderStandaloneSignIn(c: Context, title: 'Pipelines' | 'Sites', returnPath: string) {
  const target=new URL(returnPath,new URL(c.req.url).origin);
  if(target.origin!==new URL(c.req.url).origin||!returnPath.startsWith('/')||returnPath.startsWith('//')||(title!=='Sites'&&Boolean(target.search))||target.hash)throw Error('Same-origin sign-in return required');
  const nonce=crypto.randomUUID();
  c.header('Cache-Control','private, no-store');
  c.header('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
  const route=(key:'/auth/email/request-code'|'/auth/email/verify-code')=>{
    const spec=GENERATED_PUBLIC_API_ROUTE_SPECS[key];return spec.pathTemplate;
  };
  // Reuse the registered Google callback and validated management session handoff.
  // The destination was selected by the page router and checked above. Keep
  // the same destination for Google and email sign-in.
  const googleSignIn = new URL(getAppBaseUrl(c.env));
  googleSignIn.search = new URLSearchParams({login:'1',provider:'google',redirectTo:target.href}).toString();
  return c.html(managementSignInDocument(nonce,{title,returnPath:target.pathname+target.search, favicon: title === 'Pipelines' ? 'pipelines' : 'teams',
    ...(title==='Sites'?{}:{googleSignInUrl:googleSignIn.href}),requestCodePath:route('/auth/email/request-code'),verifyCodePath:route('/auth/email/verify-code')}),200);
}
