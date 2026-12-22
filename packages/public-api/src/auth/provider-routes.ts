import type { PrivateDeviceTransportEnv } from '../worker/remote-access/private-device-transport';
import type { NativeBuiltinContext } from './native-builtin-context';
import { createHash, randomBytes } from 'node:crypto';
import { EncryptJWT, jwtDecrypt, type JWTPayload } from 'jose';
import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { createAuthorizationService, isComputerId, type SessionPrincipal } from '../services/authorization-service';
import { hasGmailSendCredentials } from '../worker/gmail-send-service';
import { deploymentPolicy, isAccountBrowserOrigin, secureAuthUrl } from './deployment';
import { accountAuthProviders, AuthProviderError } from './provider-spi';
import { sameSecret } from './providers/oidc';
import { completeFederatedLogin, type FederatedLoginEnv } from './federated-login';
import type { Context } from 'hono';
import { accountLinkPage, federatedSubjectId, linkFederatedAccount } from './federated-account-link';
import type { AccountAuthIdentity } from './provider-spi';
import { browserBindingCookie, browserBindingHash, confirmNativeLogin, newUserCode, type NativeLoginConfirmation } from './native-login-confirmation';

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
function builtinClientOrigins(origin: URL): string[] {
  return origin.origin === 'https://staging.aglit.ai' ? ['https://console.staging.aglit.ai']
    : origin.origin === 'https://dev.aglit.ai' ? ['https://console.dev.aglit.ai']
    : ['https://console.aglit.ai','https://console.aglit.app'];
}
function existingAccountLogin(env: FederatedLoginEnv): string {
  const origin = installation(env);
  const configured = deploymentPolicy(env).clientOrigins[0];
  const client = configured ?? (['aglit.ai','staging.aglit.ai','dev.aglit.ai','aglit.app'].includes(origin.hostname)
    ? builtinClientOrigins(origin)[0] : origin.origin);
  const url = new URL('/',origin);
  url.searchParams.set('login','1');
  if (new URL(client).origin !== origin.origin) url.searchParams.set('redirectTo',new URL('/',client).href);
  return url.href;
}
function signInFailurePage(loginUrl: string, taggedDevice = false) {
  const message = taggedDevice
    ? 'This Tailscale connection belongs to a tagged device, so it cannot identify your personal account. Try a device signed in to Tailscale as you, or choose another sign-in method.'
    : 'Your identity provider could not complete sign-in. Try again or choose another sign-in method.';
  return '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign-in could not complete | Aglit</title><style>body{font:16px/1.6 system-ui,sans-serif;margin:0;padding:48px 24px;color:#171717;background:#fafafa}main{max-width:400px;margin:8vh auto;padding:28px;background:white;border:1px solid #e5e5e5;border-radius:16px}h1{font-size:24px;line-height:1.25}a{display:block;margin-top:24px;padding:12px 16px;border-radius:8px;background:#171717;color:white;text-align:center;text-decoration:none}</style></head><body><main><h1>Sign-in could not complete</h1><p>' + message + '</p><a href="' + loginUrl.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;') + '">Back to sign-in</a></main></body></html>';
}
type AccountRouteEnv = {Bindings: FederatedLoginEnv & PrivateDeviceTransportEnv; Variables: {
  authenticatedUser?: {id:string; email:string}; authContext?: {source:string; isImpersonating:boolean; principal?:SessionPrincipal}; sessionCsrfToken?:string|null;
}};
type AccountContext = Context<AccountRouteEnv>;
type LinkTransaction = {identity:AccountAuthIdentity; returnTo:string; nativeRequest?:string};
const linkCookie = (origin:URL, id:string) => `${origin.protocol==='https:'?'__Host-':''}aglit_oidc_link_${id}`;
export function createAccountAuthRoutes() {
  const app = new Hono<AccountRouteEnv>({ strict: false });
  app.use('*', async (c,next) => {
    c.header('Cache-Control','private, no-store');
    c.header('Referrer-Policy','no-referrer');
    c.header('X-Content-Type-Options','nosniff');
    await next();
  });
  app.onError((error,c) => {
    if (error instanceof AuthProviderError) console.warn('[Account auth] Provider operation rejected', {
      providerId: c.req.param('providerId'), code: error.code, status: error.status,
    });
    else console.warn('[Account auth] Provider operation unavailable', {
      type: error.name, frames: error.stack?.split('\n').slice(1,5),
    });
    if (c.req.path.endsWith('/callback') || c.req.path.endsWith('/start')) {
      c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
      return c.html(signInFailurePage(existingAccountLogin(c.env)), error instanceof AuthProviderError ? error.status : 503);
    }
    return c.json({error: error instanceof AuthProviderError ? error.code : 'authentication_unavailable'},
      error instanceof AuthProviderError ? error.status : 503);
  });
  app.get('/', c => {
    const policy = deploymentPolicy(c.env);
    return c.json({ version: 1, deploymentMode: policy.mode, billing: { provider: policy.billing, enabled: policy.billing !== 'disabled' },
      capabilities: { email: { enabled: hasGmailSendCredentials(c.env) },
        ...(policy.selfHosted ? { browserAccountSession: true } : {}) },
      ...(c.env.AGLIT_DEVICE_TRANSPORT_PROVIDER ? { deviceTransport: {
        provider: c.env.AGLIT_DEVICE_TRANSPORT_PROVIDER,
        ...(c.env.AGLIT_TAILSCALE_DOMAIN ? { tailnet: c.env.AGLIT_TAILSCALE_DOMAIN,
          port: c.env.ENVIRONMENT === 'development' ? 8446 : 9443 } : {}),
      } } : {}),
      ...(policy.selfHosted?{workerIdentityPublicKey:c.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY}:{}),
      ...(c.env.__aglitLoginReporting ? { loginReporting: c.env.__aglitLoginReporting } : {}),
      providers: accountAuthProviders(c.env).describe() });
  });
  // These routes are deliberately absent from the public-route allowlist. The
  // parent consolidated middleware authenticates the session and POST CSRF first.
  app.get('/:providerId/link', async c => {
    const transaction=await readLinkTransaction(c);
    const provider=accountAuthProviders(c.env).get(c.req.param('providerId'));
    return c.json({displayName:provider.displayName,email:transaction.identity.userEmail,csrfToken:c.get('sessionCsrfToken')});
  });
  app.post('/:providerId/link', async c => {
    const origin=installation(c.env);
    if(c.req.header('Origin')!==origin.origin || !c.req.header('Content-Type')?.startsWith('application/json'))
      throw new AuthProviderError('invalid_link_request',403);
    const text=await c.req.text();
    if(text.length>100)throw new AuthProviderError('invalid_link_request',400);
    let body:unknown;try{body=JSON.parse(text);}catch{throw new AuthProviderError('invalid_link_request',400);}
    if(!body || typeof body!=='object' || Object.keys(body).join(',')!=='confirm' || (body as {confirm:unknown}).confirm!==true)
      throw new AuthProviderError('invalid_link_request',400);
    const transaction=await readLinkTransaction(c),user=c.get('authenticatedUser')!;
    if(!sameSecret(c.get('sessionCsrfToken')!,c.req.header('X-AGLIT-CSRF')??''))throw new AuthProviderError('invalid_link_request',403);
    await linkFederatedAccount(c.env,transaction.identity,user.id,user.email);
    const result=await finishFederatedLogin(c,c.req.param('providerId'),transaction,true);
    c.header('Set-Cookie',`${linkCookie(origin,c.req.param('providerId'))}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${origin.protocol==='https:'?'; Secure':''}`,{append:true});
    return result;
  });
  const startLogin = async (c: AccountContext) => {
    const policy = deploymentPolicy(c.env);
    if (!policy.selfHosted) throw new AuthProviderError('auth_provider_not_enabled',403);
    const origin = installation(c.env);
    if (new URL(c.req.url).origin !== origin.origin) throw new AuthProviderError('installation_origin_mismatch',400);
    const queries = c.req.queries();
    if (Object.keys(queries).some(key=>!['return_to','native_request'].includes(key)) || queries.return_to?.length > 1)
      throw new AuthProviderError('invalid_login_request',400);
    const provider = accountAuthProviders(c.env).get(c.req.param('providerId') ?? '');
    if (provider.protocol === 'native' && ['google','apple'].includes(provider.id))
      return startBuiltinNativeBrowser(c, provider.id as 'google'|'apple', provider.displayName);
    if (!provider.authorizationUrl) throw new AuthProviderError('native_auth_flow_required',400);
    const returnTo = returnTarget(c.req.query('return_to'), origin);
    const nativeRequest=c.req.query('native_request');
    if(!nativeRequest&&c.req.method!=='GET')throw new AuthProviderError('invalid_login_request',400);
    if(nativeRequest){
      if(!/^[A-Za-z0-9_-]{43}$/.test(nativeRequest)||c.req.query('return_to'))throw new AuthProviderError('invalid_native_login');
      const pending=await c.env.USER_SESSIONS.get<NativeLogin>(nativeKey(nativeRequest),'json');
      if(!pending||pending.providerId!==provider.id||pending.expiresAt<=Date.now()||pending.approved)throw new AuthProviderError('invalid_native_login');
      const page=await confirmPendingLogin(c,nativeRequest,pending,provider.displayName);
      if(page)return page;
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
  };
  app.get('/:providerId/start', startLogin);
  // Submits the code from the confirmation page.
  app.post('/:providerId/start', startLogin);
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
    if (c.req.query('error')) {
      if (typeof payload.nativeRequest === 'string' && /^[A-Za-z0-9_-]{43}$/.test(payload.nativeRequest)) {
        const key = nativeKey(payload.nativeRequest);
        const pending = await c.env.USER_SESSIONS.get<NativeLogin>(key, 'json');
        if (pending && pending.providerId === provider.id && pending.expiresAt > Date.now() && !pending.approved) {
          pending.failed = 'identity_provider_denied';
          await c.env.USER_SESSIONS.put(key, JSON.stringify(pending), {expirationTtl: 600});
        }
      }
      c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
      const taggedDevice = provider.id === 'tailscale' && c.req.query('error_description') === "tagged node doesn't have a user identity";
      return c.html(signInFailurePage(existingAccountLogin(c.env),taggedDevice), 403);
    }
    const code = c.req.query('code');
    if (!code || code.length > 4096) throw new AuthProviderError('authorization_code_required',400);
    const identity = await provider.authenticate({flow:'authorization-code',code,redirectUri:payload.redirectUri,codeVerifier:payload.verifier,nonce:payload.nonce});
    if (identity instanceof Response) return identity;
    const transaction:LinkTransaction = {identity, returnTo:payload.returnTo, ...(typeof payload.nativeRequest==='string'?{nativeRequest:payload.nativeRequest}:{})};
    try { return await finishFederatedLogin(c,provider.id,transaction); }
    catch (error) {
      if (!(error instanceof AuthProviderError) || error.code !== 'explicit_account_link_required') throw error;
      // Keep only verified claims in a short-lived, browser-bound HttpOnly proof.
      const proof = await new EncryptJWT(transaction).setProtectedHeader({alg:'dir',enc:'A256GCM'})
        .setIssuedAt().setIssuer('aglit-oidc-link').setAudience(origin.origin)
        .setExpirationTime(Math.min(Math.floor(Date.now()/1000)+300,identity.tokenExpiresAt??0)).encrypt(transactionKey(c.env));
      c.header('Set-Cookie',`${linkCookie(origin,provider.id)}=${proof}; HttpOnly; SameSite=Lax; Path=/; Max-Age=300${origin.protocol==='https:'?'; Secure':''}`,{append:true});
      const nonce=random();
      c.header('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
      return c.html(accountLinkPage(provider.id,nonce,existingAccountLogin(c.env)),200);
    }
  });
  return app;
}

const BROWSER_ACCOUNT_COOKIE = '__Host-aglit_account_server';
// Browser sessions last until sign-out; 400 days is the browser cookie ceiling.
const BROWSER_COOKIE_AGE_SECONDS = 400 * 24 * 60 * 60;



type NativeLogin=NativeLoginConfirmation&{providerId:string;challenge:string;expiresAt:number;persistentSession?:boolean;failed?:'additional_verification_required'|'identity_provider_denied'|'confirmation_failed';approved?:{sessionId:string;csrfToken:string;user:Record<string,unknown>;expiresAt:string}};
const nativeKey=(id:string)=>'native-login:'+createHash('sha256').update(id).digest('hex');
async function confirmPendingLogin(c:AccountContext,nativeRequest:string,pending:NativeLogin,providerName:string):Promise<Response|null>{
 const key=nativeKey(nativeRequest);
 if(pending.failed||typeof pending.userCode!=='string')throw new AuthProviderError('invalid_native_login');
 return confirmNativeLogin(c,{origin:installation(c.env),providerId:pending.providerId,providerName,requestRef:key.slice(-12),pending,
  save:change=>c.env.USER_SESSIONS.put(key,JSON.stringify({...pending,...change}),{expirationTtl:600})});
}
export function createNativeAccountAuthRoutes(){
 const app=new Hono<{Bindings:FederatedLoginEnv}>({strict:false});
 app.use('*',async(c,next)=>{
  c.header('Cache-Control','no-store');c.header('Referrer-Policy','no-referrer');
  const policy=deploymentPolicy(c.env);if(!policy.selfHosted)return c.json({error:'not_found'},404);
  const origin=installation(c.env),caller=c.req.header('Origin');
  // Each internal installation uses its own Console, with no cross-environment fallback.
  const builtinClients=builtinClientOrigins(origin);
  if(new URL(c.req.url).origin!==origin.origin||caller&&![origin.origin,...builtinClients,...policy.clientOrigins].includes(caller))return c.json({error:'invalid_origin'},403);
  await next();
 });
 app.onError((error,c)=>{
  console.warn('[Account auth] Native sign-in request failed',{path:c.req.path,status:400,reason:error instanceof AuthProviderError?error.code:error.name});
  return c.json({error:'native_login_unavailable'},400);
 });
 app.post('/start',async c=>{
  if(!c.env.AGLIT_ARTIFACTS) return c.json({error:'native_login_unavailable'},503);
  const raw=await c.req.text();if(raw.length>2048)return c.json({error:'invalid_request'},400);
  const body=JSON.parse(raw);
  if(!body||Array.isArray(body)||Object.keys(body).some(key=>!['browserSession','computerId','codeChallenge','providerId'].includes(key))||
    (body.browserSession!==undefined&&body.browserSession!==true)||
    (body.computerId!==undefined&&(!isComputerId(body.computerId)||body.browserSession===true))||
    typeof body.codeChallenge!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.codeChallenge)||typeof body.providerId!=='string')
    return c.json({error:'invalid_request'},400);
  const provider=accountAuthProviders(c.env).get(body.providerId);if(provider.protocol!=='oidc'&&!(provider.protocol==='native'&&['google','apple'].includes(provider.id)))return c.json({error:'unsupported_provider'},400);
  const requestId=random(),expiresAt=Date.now()+300000;
  const caller = c.req.header('Origin');
  const browserOrigin = body.browserSession === true ? caller : undefined;
  if (body.browserSession === true && !isAccountBrowserOrigin(installation(c.env).origin, caller))
    return c.json({error:'invalid_origin'},403);
  const origin=installation(c.env),userCode=newUserCode();
  let browserBinding:string|undefined;
  if(browserOrigin){
    const proof=random();browserBinding=browserBindingHash(proof);
    setCookie(c,browserBindingCookie(origin),proof,{secure:true,httpOnly:true,sameSite:'Lax',path:'/',maxAge:300});
  }
  await c.env.USER_SESSIONS.put(nativeKey(requestId),JSON.stringify({providerId:provider.id,userCode,browserBinding,
    challenge:body.codeChallenge,expiresAt,browserOrigin,computerId:body.computerId,
    persistentSession:Boolean(browserOrigin)||c.req.header('X-Aglit-Native-Session')==='persistent-v1'}),{expirationTtl:600});
  const url=new URL('/auth/providers/'+provider.id+'/start',installation(c.env));url.searchParams.set('native_request',requestId);
  return c.json({requestId,userCode,authorizationUrl:url.href,expiresAt:new Date(expiresAt).toISOString()});
 });
 app.post('/exchange',async c=>{
  const raw=await c.req.text();if(raw.length>2048)return c.json({error:'invalid_request'},400);
  const body=JSON.parse(raw);if(!body||Object.keys(body).sort().join(',')!=='codeVerifier,requestId'||typeof body.requestId!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.requestId)||typeof body.codeVerifier!=='string'||!/^[A-Za-z0-9_-]{43,128}$/.test(body.codeVerifier))return c.json({error:'invalid_request'},400);
  const key=nativeKey(body.requestId),pending=await c.env.USER_SESSIONS.get<NativeLogin>(key,'json');
  if(!pending||pending.expiresAt<=Date.now()||!sameSecret(pending.challenge,createHash('sha256').update(body.codeVerifier).digest('base64url')))return c.json({error:'invalid_native_login'},401);
  if (pending.browserOrigin && pending.browserOrigin !== c.req.header('Origin'))
    return c.json({error:'invalid_origin'},403);
  if(pending.failed)return c.json({error:'native_login_failed'},403);
  if(!pending.approved)return c.json({pending:true},202);
  const claim=await c.env.AGLIT_ARTIFACTS?.put('native-login/used/'+key,'1',{onlyIf:{etagDoesNotMatch:'*'}});if(!claim)return c.json({error:'native_login_used'},409);
  await c.env.USER_SESSIONS.delete(key);
  if (!pending.browserOrigin) return c.json(pending.approved);

  const auth = createAuthorizationService(c.env);
  const session = await auth.validateSession(pending.approved.sessionId);
  if (!session || session.email !== pending.approved.user.email) return c.json({error:'invalid_native_login'},401);
  setCookie(c, BROWSER_ACCOUNT_COOKIE, auth.toSessionCookieValue(session),
    { secure:true, httpOnly:true, sameSite:'Strict', path:'/', maxAge:BROWSER_COOKIE_AGE_SECONDS });
  return c.json({ sessionId:auth.toBrowserTransferSessionCookieValue(session), csrfToken:session.csrfToken,
    user:pending.approved.user, expiresAt:session.expiresAt });
 });
 app.post('/browser-session', async c => {
  if (!isAccountBrowserOrigin(installation(c.env).origin, c.req.header('Origin')))
    return c.json({error:'invalid_origin'},403);
  const accountCookie = getCookie(c, BROWSER_ACCOUNT_COOKIE);
  const auth = createAuthorizationService(c.env);
  // Email-code login on the hosted Dev/Staging site sets its normal session cookie.
  // A selected company installation continues to require its own account cookie.
  const hosted = ['https://dev.aglit.ai', 'https://staging.aglit.ai'].includes(installation(c.env).origin);
  const cookie = accountCookie ?? (hosted ? auth.extractSessionFromCookie(c.req.header('Cookie') ?? null) : null);
  const session = cookie ? await auth.validateSession(cookie) : null;
  if (!session) return c.json({error:'browser_session_unavailable'},401);
  if (accountCookie) setCookie(c, BROWSER_ACCOUNT_COOKIE, auth.toSessionCookieValue(session),
    { secure:true, httpOnly:true, sameSite:'Strict', path:'/', maxAge:BROWSER_COOKIE_AGE_SECONDS });
  return c.json({ sessionId:auth.toBrowserTransferSessionCookieValue(session), csrfToken:session.csrfToken,
    user:{ id:session.userId,email:session.email },
    expiresAt:session.expiresAt });
 });
 return app;
}


function builtinCookie(origin: URL, provider: 'google'|'apple') {
  return `${origin.protocol==='https:'?'__Host-':''}aglit_native_${provider}`;
}
function cookieHeader(origin: URL, provider: 'google'|'apple', value: string, clear=false) {
  return `${builtinCookie(origin,provider)}=${value}; HttpOnly; Path=/; SameSite=${provider==='apple'?'None':'Lax'}; Max-Age=${clear?0:300}${origin.protocol==='https:'?'; Secure':''}`;
}
async function startBuiltinNativeBrowser(c: AccountContext, provider: 'google'|'apple', providerName: string) {
  const request=c.req.raw,env=c.env;
  const origin=installation(env),url=new URL(request.url);
  if(url.origin!==origin.origin||!deploymentPolicy(env).selfHosted||provider==='apple'&&origin.protocol!=='https:')throw new AuthProviderError('invalid_native_login');
  const queries=[...url.searchParams.keys()];
  if(queries.length!==1||queries[0]!=='native_request')throw new AuthProviderError('invalid_native_login');
  const nativeRequest=url.searchParams.get('native_request')!;
  if(!/^[A-Za-z0-9_-]{43}$/.test(nativeRequest))throw new AuthProviderError('invalid_native_login');
  const pending=await env.USER_SESSIONS.get<NativeLogin>(nativeKey(nativeRequest),'json');
  if(!pending||pending.providerId!==provider||pending.expiresAt<=Date.now()||pending.approved)throw new AuthProviderError('invalid_native_login');
  const page=await confirmPendingLogin(c,nativeRequest,pending,providerName);
  if(page)return page;
  const config=env as FederatedLoginEnv & {GOOGLE_LOGIN_CLIENT_ID?:string;APPLE_CLIENT_ID?:string};
  const clientId=provider==='google'?config.GOOGLE_LOGIN_CLIENT_ID:config.APPLE_CLIENT_ID;
  if(!clientId?.trim())throw new AuthProviderError('auth_provider_unavailable',503);
  const state=`aglit-native.${provider}.${random()}`,nonce=random(),verifier=random();
  const redirectUri=origin.origin+(provider==='google'?'/oauth/callback':'/auth/apple/callback');
  const encrypted=await new EncryptJWT({providerId:provider,state,nonce,verifier,redirectUri,nativeRequest})
    .setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuedAt().setIssuer('aglit-native-builtin-login')
    .setAudience(origin.origin).setExpirationTime('5m').encrypt(transactionKey(env));
  const location=new URL(provider==='google'?'https://accounts.google.com/o/oauth2/v2/auth':'https://appleid.apple.com/auth/authorize');
  location.search=new URLSearchParams({client_id:clientId,redirect_uri:redirectUri,state,nonce,
    response_type:provider==='google'?'code':'code id_token',scope:provider==='google'?'openid email profile':'name email',
    ...(provider==='google'?{code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}:{response_mode:'form_post'})}).toString();
  return new Response(null,{status:302,headers:{Location:location.href,'Set-Cookie':cookieHeader(origin,provider,encrypted),'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}});
}
/** Native-only callback interception. Matching invalid transactions never fall
 * through to the legacy hosted/deep-link callback, which has a different contract. */
export async function handleBuiltinNativeCallback(request: Request, env: FederatedLoginEnv, provider: 'google'|'apple',
  runBuiltin:(request:Request,context:NativeBuiltinContext)=>Promise<Response>):Promise<Response|null> {
  let origin=new URL(request.url);const url=new URL(request.url),name=builtinCookie(origin,provider);
  const cookies=(request.headers.get('cookie')||'').split(';').map(value=>value.trim());
  const cookieValues=cookies.filter(value=>value.startsWith(name+'=')).map(value=>value.slice(name.length+1));
  const hasNativeCookie=cookieValues.length>0;
  const input=provider==='apple'?new URLSearchParams(await request.clone().text()):url.searchParams;
  const state=input.get('state');
  if(!hasNativeCookie&&!state?.startsWith('aglit-native.'))return null;
  const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','Content-Type':'text/html; charset=utf-8','X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",'Set-Cookie':cookieHeader(origin,provider,'',true)};
  let failureStage='request_binding';
  let sessionResultDiagnostic='';
  try {
    origin=installation(env);
    if(!deploymentPolicy(env).selfHosted||url.origin!==origin.origin||provider==='apple'&&(origin.protocol!=='https:'||request.method!=='POST'||!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))||provider==='google'&&request.method!=='GET'||cookieValues.length!==1||!state||[...input.keys()].some(key=>input.getAll(key).length!==1))throw new AuthProviderError('invalid_native_login');
    accountAuthProviders(env).get(provider);
    failureStage='transaction_cookie';
    const {payload}=await jwtDecrypt(cookieValues[0],transactionKey(env),{issuer:'aglit-native-builtin-login',audience:origin.origin});
    failureStage='transaction_binding';
    const redirectUri=origin.origin+(provider==='google'?'/oauth/callback':'/auth/apple/callback');
    if(payload.providerId!==provider||payload.redirectUri!==redirectUri||typeof payload.state!=='string'||!sameSecret(payload.state,state)||typeof payload.nonce!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(payload.nonce)||typeof payload.verifier!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(payload.verifier)||typeof payload.nativeRequest!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(payload.nativeRequest))throw new AuthProviderError('invalid_native_login');
    failureStage='pending_request';
    const key=nativeKey(payload.nativeRequest),pending=await env.USER_SESSIONS.get<NativeLogin>(key,'json');
    if(!pending||pending.providerId!==provider||pending.approved||pending.expiresAt<=Date.now())throw new AuthProviderError('invalid_native_login');
    failureStage='provider_denied';
    if(input.get('error'))throw new AuthProviderError('identity_provider_denied',403);
    // The existing atomic store is the callback replay claim as well as the
    // separate PKCE exchange claim. No second auth store or reset is introduced.
    failureStage='callback_claim';
    const claim=await env.AGLIT_ARTIFACTS?.put('native-login/callback-used/'+createHash('sha256').update(state).digest('hex'),'1',{onlyIf:{etagDoesNotMatch:'*'}});
    if(!claim)throw new AuthProviderError('native_login_used',409);
    failureStage='provider_input';
    let body:Record<string,unknown>;
    if(provider==='google'){
      const code=input.get('code');if(!code||code.length>4096)throw new AuthProviderError('authorization_code_required',400);
      body={provider,authorizationCode:code,redirectUri,oauthClientId:(env as FederatedLoginEnv & {GOOGLE_LOGIN_CLIENT_ID?:string}).GOOGLE_LOGIN_CLIENT_ID,oauthCredentialSource:'login_explicit'};
    }else{
      const token=input.get('id_token');if(!token||token.length>16384)throw new AuthProviderError('identity_token_required',400);
      const code=input.get('code');if(code&&code.length>4096)throw new AuthProviderError('invalid_native_login');
      body={provider,identityToken:token,...(code?{authorizationCode:code}:{}),redirectUri};
      // Apple names are optional display data, never identity or authorization.
      const raw=input.get('user');if(raw&&raw.length<=4096){try{const user=JSON.parse(raw);if(typeof user.name?.firstName==='string')body.firstName=user.name.firstName.slice(0,200);if(typeof user.name?.lastName==='string')body.lastName=user.name.lastName.slice(0,200);}catch{throw new AuthProviderError('invalid_native_login');}}
    }
    let googleFailure: import('./native-builtin-context').NativeGoogleFailure | undefined;
    let captured: {sessionId:string;csrfToken:string;user:Record<string,unknown>;expiresAt:string}|null=null;
    const context:NativeBuiltinContext={provider,persistentSession:pending.persistentSession===true,browserSession:Boolean(pending.browserOrigin),computerId:pending.computerId,nonce:payload.nonce,...(provider==='google'?{codeVerifier:payload.verifier,reportGoogleFailure:(failure: import('./native-builtin-context').NativeGoogleFailure)=>{googleFailure=failure;}}:{}),capture:async session=>{
      if(!session.sessionId||!session.csrfToken||typeof session.user.email!=='string'||!Number.isFinite(Date.parse(session.expiresAt))||Date.parse(session.expiresAt)<=Date.now())throw new AuthProviderError('invalid_native_login');
      captured=session;

    }};
    failureStage='canonical_login';
    const response=await runBuiltin(new Request(origin.origin+'/create-with-oauth',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin.origin},body:JSON.stringify(body)}),context);
    // Never forward the normal OAuth response/cookies/provider tokens into the
    // browser. Incomplete second-factor flows cannot approve native exchange.
    const finalPayload=await response.clone().json().catch(()=>null) as {sessionId?:unknown;csrfToken?:unknown}|null;
    const accepted=captured as {sessionId:string;csrfToken:string;user:Record<string,unknown>;expiresAt:string}|null;
    failureStage='session_result';
    sessionResultDiagnostic=`; google=${googleFailure||'none'}; status=${response.status}; captured=${Boolean(accepted)}; sessionMatch=${Boolean(accepted&&finalPayload?.sessionId===accepted.sessionId)}; csrfMatch=${Boolean(accepted&&finalPayload?.csrfToken===accepted.csrfToken)}`;
    if(response.status!==201||!accepted||finalPayload?.sessionId!==accepted.sessionId||finalPayload?.csrfToken!==accepted.csrfToken){
      const latest=await env.USER_SESSIONS.get<NativeLogin>(key,'json');
      if(latest&&!latest.approved&&latest.providerId===provider&&sameSecret(latest.challenge,pending.challenge)&&latest.expiresAt>Date.now()){
        latest.failed='additional_verification_required';await env.USER_SESSIONS.put(key,JSON.stringify(latest),{expirationTtl:600});
      }
      throw new AuthProviderError('additional_verification_required',403);
    }
    failureStage='approval_binding';
    const latest=await env.USER_SESSIONS.get<NativeLogin>(key,'json');
    if(!latest||latest.providerId!==provider||latest.approved||latest.failed||latest.expiresAt<=Date.now()||!sameSecret(latest.challenge,pending.challenge)||!Number.isFinite(Date.parse(accepted.expiresAt))||Date.parse(accepted.expiresAt)<=Date.now())throw new AuthProviderError('invalid_native_login');
    failureStage='approval_persist';
    latest.approved=accepted;await env.USER_SESSIONS.put(key,JSON.stringify(latest),{expirationTtl:600});
    return new Response('<!doctype html><html><head><title>Sign-in complete</title></head><body><h1>Sign-in complete</h1><p>Return to Aglit. You can close this window.</p></body></html>',{status:200,headers});
  }catch{
    return new Response(`<!doctype html><html><head><title>Sign-in incomplete</title></head><body><h1>Sign-in could not finish</h1><p>Additional verification may be required. Return to Aglit and retry. No device access was granted.</p><p>Reference: ${failureStage}${sessionResultDiagnostic}</p></body></html>`,{status:403,headers:{...headers,'X-Aglit-Native-Error-Stage':failureStage}});
  }
}

async function readLinkTransaction(c:AccountContext):Promise<LinkTransaction> {
  const providerId=c.req.param('providerId');
  if(!providerId)throw new AuthProviderError('invalid_link_request',400);
  const origin=installation(c.env),provider=accountAuthProviders(c.env).get(providerId);
  const actor=c.get('authContext'),user=c.get('authenticatedUser');
  if(!deploymentPolicy(c.env).selfHosted || provider.protocol!=='oidc' || new URL(c.req.url).origin!==origin.origin ||
      !user || actor?.source!=='session' || actor.principal!=='human' || actor.isImpersonating || !c.get('sessionCsrfToken'))
    throw new AuthProviderError('account_sign_in_required',401);
  const cookie=getCookie(c,linkCookie(origin,provider.id));
  if(!cookie || cookie.length>8192)throw new AuthProviderError('account_link_expired',401);
  let payload:JWTPayload;
  try{({payload}=await jwtDecrypt(cookie,transactionKey(c.env),{issuer:'aglit-oidc-link',audience:origin.origin}));}
  catch{throw new AuthProviderError('account_link_expired',401);}
  const transaction=payload as unknown as LinkTransaction,identity=transaction.identity;
  if(!identity || !identity.authority || typeof identity.userEmail!=='string' || typeof transaction.returnTo!=='string' ||
      identity.authority.issuer!==deploymentPolicy(c.env).oidc.find(p=>p.id===provider.id)?.issuer ||
      (identity.tokenExpiresAt??0)*1000<=Date.now())throw new AuthProviderError('invalid_federated_identity');
  federatedSubjectId(identity);
  const target = new URL(transaction.returnTo);
  if(target.origin!==origin.origin)throw new AuthProviderError('invalid_login_return_path',400);
  returnTarget(target.pathname+target.search,origin);
  if(user.email!==identity.userEmail.trim().toLowerCase())throw new AuthProviderError('account_link_mismatch',403);
  return transaction;
}
async function finishFederatedLogin(c:AccountContext,providerId:string,transaction:LinkTransaction,json=false) {
  const {identity}=transaction,origin=installation(c.env);
  let pending:NativeLogin|null=null;
  if(transaction.nativeRequest!==undefined){
    if(!/^[A-Za-z0-9_-]{43}$/.test(transaction.nativeRequest))throw new AuthProviderError('invalid_native_login');
    pending=await c.env.USER_SESSIONS.get<NativeLogin>(nativeKey(transaction.nativeRequest),'json');
    if(!pending||pending.providerId!==providerId||pending.expiresAt<=Date.now()||pending.approved)throw new AuthProviderError('invalid_native_login');
  }
  const principal = !pending || pending.browserOrigin ? 'human' :
    pending.computerId ? { computerId: pending.computerId } : null;
  const {auth,session,cookieValue,maxAge}=await completeFederatedLogin(c.env,identity,pending?.persistentSession===true,principal);
  if(pending&&transaction.nativeRequest){
    pending.approved={sessionId:cookieValue,csrfToken:session.csrfToken,user:{id:session.userId,email:session.email,firstName:identity.firstName??'',lastName:identity.lastName??'',provider:'oidc'},expiresAt:session.expiresAt};
    await c.env.USER_SESSIONS.put(nativeKey(transaction.nativeRequest),JSON.stringify(pending),{expirationTtl:600});
  }
  const options={secure:origin.protocol==='https:',sameSite:'Lax' as const,maxAgeSeconds:maxAge};
  c.header('Set-Cookie',`${auth.getSessionCookieName()}=${auth.toBrowserTransferSessionCookieValue(session)}; ${auth.getSecureCookieOptions(options)}`,{append:true});
  c.header('Set-Cookie',`${auth.getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${auth.getCsrfCookieOptions(options)}`,{append:true});
  if(c.env.__aglitReportLogin)c.executionCtx.waitUntil(c.env.__aglitReportLogin(identity.userEmail).catch(()=>{}));
  const redirectUrl=returnTarget(new URL(transaction.returnTo).pathname+new URL(transaction.returnTo).search,origin);
  if(json)return c.json({redirectUrl,native:Boolean(pending)});
  if(pending)return c.html('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign-in complete</title></head><body><h1>Sign-in complete</h1><p>Return to Aglit. You can close this window.</p></body></html>');
  return c.redirect(redirectUrl,303);
}
