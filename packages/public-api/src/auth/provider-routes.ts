import { createHash, randomBytes } from 'node:crypto';
import { EncryptJWT, jwtDecrypt, type JWTPayload } from 'jose';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { deploymentPolicy, secureAuthUrl } from './deployment';
import { accountAuthProviders, AuthProviderError } from './provider-spi';
import { sameSecret } from './providers/oidc';
import { completeFederatedLogin, type FederatedLoginEnv } from './federated-login';

export function installation(env: FederatedLoginEnv): URL {
  const policy = deploymentPolicy(env);
  if (!env.AGLIT_APP_ORIGIN) throw new AuthProviderError('installation_origin_required', 503);
  const origin = secureAuthUrl(env.AGLIT_APP_ORIGIN, policy.allowLoopback);
  if (origin.origin !== env.AGLIT_APP_ORIGIN) throw new AuthProviderError('invalid_installation_origin', 503);
  return origin;
}
function transactionKey(env: FederatedLoginEnv): Uint8Array {
  if (!env.SESSION_HMAC_SECRET || env.SESSION_HMAC_SECRET.length < 32) throw new AuthProviderError('session_signing_key_required', 503);
  return createHash('sha256').update('aglit-oidc-transaction\0' + env.SESSION_HMAC_SECRET).digest();
}
function returnTarget(value: string | undefined, origin: URL): string {
  const candidate = value ?? '/';
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('\\') || /[\r\n]/.test(candidate))
    throw new AuthProviderError('invalid_login_return_path', 400);
  const target = new URL(candidate, origin);
  if (target.origin !== origin.origin) throw new AuthProviderError('invalid_login_return_path', 400);
  return target.href;
}
const random = () => randomBytes(32).toString('base64url');
export function createAccountAuthRoutes() {
  const app = new Hono<{Bindings: FederatedLoginEnv}>({ strict: false });
  app.use('*', async (c,next) => {
    c.header('Cache-Control','private, no-store');
    c.header('Referrer-Policy','no-referrer');
    c.header('X-Content-Type-Options','nosniff');
    await next();
  });
  app.onError((error,c) => {
    if (!(error instanceof AuthProviderError)) console.warn('[Account auth] Provider operation unavailable', {
      type: error.name, frames: error.stack?.split('\n').slice(1,5),
    });
    return c.json({error: error instanceof AuthProviderError ? error.code : 'authentication_unavailable'},
      error instanceof AuthProviderError ? error.status : 503);
  });
  app.get('/', c => {
    const policy = deploymentPolicy(c.env);
    return c.json({ version: 1, deploymentMode: policy.mode, billing: { provider: policy.billing, enabled: policy.billing !== 'disabled' },
      ...(policy.selfHosted?{workerIdentityPublicKey:c.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY}:{}),
      ...(c.env.__aglitLoginReporting ? { loginReporting: c.env.__aglitLoginReporting } : {}),
      providers: accountAuthProviders(c.env).describe() });
  });
  app.get('/:providerId/start', async c => {
    const policy = deploymentPolicy(c.env);
    if (!policy.selfHosted) throw new AuthProviderError('auth_provider_not_enabled',403);
    const origin = installation(c.env);
    if (new URL(c.req.url).origin !== origin.origin) throw new AuthProviderError('installation_origin_mismatch',400);
    const queries = c.req.queries();
    if (Object.keys(queries).some(key=>!['return_to','native_request'].includes(key)) || queries.return_to?.length > 1)
      throw new AuthProviderError('invalid_login_request',400);
    const provider = accountAuthProviders(c.env).get(c.req.param('providerId'));
    if (!provider.authorizationUrl) throw new AuthProviderError('native_auth_flow_required',400);
    const returnTo = returnTarget(c.req.query('return_to'), origin);
    const nativeRequest=c.req.query('native_request');
    if(nativeRequest){
      if(!/^[A-Za-z0-9_-]{43}$/.test(nativeRequest)||c.req.query('return_to'))throw new AuthProviderError('invalid_native_login');
      const pending=await c.env.USER_SESSIONS.get<NativeLogin>(nativeKey(nativeRequest),'json');
      if(!pending||pending.providerId!==provider.id||pending.expiresAt<=Date.now()||pending.approved)throw new AuthProviderError('invalid_native_login');
    }
    const state = random(), nonce = random(), verifier = random();
    const redirectUri = origin.origin + '/auth/providers/' + provider.id + '/callback';
    const location = await provider.authorizationUrl({ state, nonce, redirectUri, codeChallenge: createHash('sha256').update(verifier).digest('base64url') });
    const encrypted = await new EncryptJWT({ state, nonce, verifier, redirectUri, returnTo, providerId: provider.id, ...(nativeRequest?{nativeRequest}:{}) })
      .setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuedAt().setIssuer('aglit-oidc-login')
      .setAudience(origin.origin).setExpirationTime('5m').encrypt(transactionKey(c.env));
    const secure = origin.protocol === 'https:';
    c.header('Set-Cookie', `${secure?'__Host-':''}aglit_oidc_${provider.id}=${encrypted}; HttpOnly; SameSite=Lax; Path=/; Max-Age=300${secure?'; Secure':''}`);
    return c.redirect(location,302);
  });
  app.get('/:providerId/callback', async c => {
    const origin = installation(c.env);
    if (new URL(c.req.url).origin !== origin.origin) throw new AuthProviderError('installation_origin_mismatch',400);
    const provider = accountAuthProviders(c.env).get(c.req.param('providerId'));
    if (provider.protocol !== 'oidc') throw new AuthProviderError('invalid_auth_flow',400);
    const query = c.req.queries();
    if (Object.keys(query).some(key=>!['code','state','error','error_description','iss','session_state'].includes(key)) ||
        Object.values(query).some(values=>values.length !== 1) || !c.req.query('state')) throw new AuthProviderError('invalid_login_callback',400);
    const name = `${origin.protocol==='https:'?'__Host-':''}aglit_oidc_${provider.id}`;
    const cookie = getCookie(c,name);
    if (!cookie || cookie.length > 8192) throw new AuthProviderError('login_transaction_missing');
    let payload: JWTPayload;
    try { ({payload} = await jwtDecrypt(cookie,transactionKey(c.env),{issuer:'aglit-oidc-login',audience:origin.origin})); }
    catch { throw new AuthProviderError('invalid_or_expired_login_transaction'); }
    if (payload.providerId !== provider.id || typeof payload.state !== 'string' || !sameSecret(payload.state,c.req.query('state')!) ||
        typeof payload.nonce !== 'string' || typeof payload.verifier !== 'string' || typeof payload.redirectUri !== 'string' || typeof payload.returnTo !== 'string')
      throw new AuthProviderError('login_transaction_mismatch');
    const expectedIssuer = deploymentPolicy(c.env).oidc.find(value=>value.id===provider.id)?.issuer;
    if (c.req.query('iss') !== undefined && c.req.query('iss') !== expectedIssuer) throw new AuthProviderError('oidc_issuer_mismatch');
    c.header('Set-Cookie',`${name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${origin.protocol==='https:'?'; Secure':''}`);
    if (c.req.query('error')) throw new AuthProviderError('identity_provider_denied',403);
    const code = c.req.query('code');
    if (!code || code.length > 4096) throw new AuthProviderError('authorization_code_required',400);
    const identity = await provider.authenticate({flow:'authorization-code',code,redirectUri:payload.redirectUri,codeVerifier:payload.verifier,nonce:payload.nonce});
    if (identity instanceof Response) return identity;
    let pending: NativeLogin|null=null;
    if(payload.nativeRequest!==undefined){
      if(typeof payload.nativeRequest!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(payload.nativeRequest))throw new AuthProviderError('invalid_native_login');
      pending=await c.env.USER_SESSIONS.get<NativeLogin>(nativeKey(payload.nativeRequest),'json');
      if(!pending||pending.providerId!==provider.id||pending.expiresAt<=Date.now()||pending.approved)throw new AuthProviderError('invalid_native_login');
    }
    const {auth,session,cookieValue,maxAge} = await completeFederatedLogin(c.env,identity);
    if(pending&&typeof payload.nativeRequest==='string'){
      pending.approved={sessionId:cookieValue,csrfToken:session.csrfToken,user:{id:session.userId,email:session.email,firstName:identity.firstName??'',lastName:identity.lastName??'',provider:'oidc'},expiresAt:session.expiresAt};
      await c.env.USER_SESSIONS.put(nativeKey(payload.nativeRequest),JSON.stringify(pending),{expirationTtl:600});
    }
    const options = {secure:origin.protocol==='https:',sameSite:'Lax' as const,maxAgeSeconds:maxAge};
    c.header('Set-Cookie',`${auth.getSessionCookieName()}=${cookieValue}; ${auth.getSecureCookieOptions(options)}`,{append:true});
    c.header('Set-Cookie',`${auth.getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${auth.getCsrfCookieOptions(options)}`,{append:true});
    if(c.env.__aglitReportLogin)c.executionCtx.waitUntil(c.env.__aglitReportLogin(identity.userEmail).catch(()=>{}));
    if(pending)return c.html('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign-in complete</title></head><body><h1>Sign-in complete</h1><p>Return to Aglit. You can close this window.</p></body></html>');
    return c.redirect(returnTarget(new URL(payload.returnTo).pathname + new URL(payload.returnTo).search,origin),303);
  });
  return app;
}

type NativeLogin={providerId:string;challenge:string;expiresAt:number;approved?:{sessionId:string;csrfToken:string;user:Record<string,unknown>;expiresAt:string}};
const nativeKey=(id:string)=>'native-login:'+createHash('sha256').update(id).digest('hex');
export function createNativeAccountAuthRoutes(){
 const app=new Hono<{Bindings:FederatedLoginEnv}>({strict:false});
 app.use('*',async(c,next)=>{c.header('Cache-Control','no-store');c.header('Referrer-Policy','no-referrer');if(!deploymentPolicy(c.env).selfHosted)return c.json({error:'not_found'},404);const origin=installation(c.env);if(new URL(c.req.url).origin!==origin.origin||c.req.header('Origin')&&![origin.origin,'https://console.aglit.ai','https://console.aglit.app',...deploymentPolicy(c.env).clientOrigins].includes(c.req.header('Origin')!))return c.json({error:'invalid_origin'},403);await next();});
 app.onError((_error,c)=>c.json({error:'native_login_unavailable'},400));
 app.post('/start',async c=>{
  if(!c.env.AGLIT_ARTIFACTS) return c.json({error:'native_login_unavailable'},503);
  const raw=await c.req.text();if(raw.length>2048)return c.json({error:'invalid_request'},400);
  const body=JSON.parse(raw);if(!body||Object.keys(body).sort().join(',')!=='codeChallenge,providerId'||typeof body.codeChallenge!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.codeChallenge)||typeof body.providerId!=='string')return c.json({error:'invalid_request'},400);
  const provider=accountAuthProviders(c.env).get(body.providerId);if(provider.protocol!=='oidc')return c.json({error:'unsupported_provider'},400);
  const requestId=random(),expiresAt=Date.now()+300000;
  await c.env.USER_SESSIONS.put(nativeKey(requestId),JSON.stringify({providerId:provider.id,challenge:body.codeChallenge,expiresAt}),{expirationTtl:600});
  const url=new URL('/auth/providers/'+provider.id+'/start',installation(c.env));url.searchParams.set('native_request',requestId);
  return c.json({requestId,authorizationUrl:url.href,expiresAt:new Date(expiresAt).toISOString()});
 });
 app.post('/exchange',async c=>{
  const raw=await c.req.text();if(raw.length>2048)return c.json({error:'invalid_request'},400);
  const body=JSON.parse(raw);if(!body||Object.keys(body).sort().join(',')!=='codeVerifier,requestId'||typeof body.requestId!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.requestId)||typeof body.codeVerifier!=='string'||!/^[A-Za-z0-9_-]{43,128}$/.test(body.codeVerifier))return c.json({error:'invalid_request'},400);
  const key=nativeKey(body.requestId),pending=await c.env.USER_SESSIONS.get<NativeLogin>(key,'json');
  if(!pending||pending.expiresAt<=Date.now()||!sameSecret(pending.challenge,createHash('sha256').update(body.codeVerifier).digest('base64url')))return c.json({error:'invalid_native_login'},401);
  if(!pending.approved)return c.json({pending:true},202);
  const claim=await c.env.AGLIT_ARTIFACTS?.put('native-login/used/'+key,'1',{onlyIf:{etagDoesNotMatch:'*'}});if(!claim)return c.json({error:'native_login_used'},409);
  await c.env.USER_SESSIONS.delete(key);
  return c.json(pending.approved);
 });
 return app;
}
