import {getDefaultPublicApiBaseUrl,getPublicApiBaseUrl} from '../../config/remote-config';
import {isProductionAppHostname,isHostedEnvironmentAppHostname} from '@aglit-ai/types';
import {spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import type {FileStorageManager} from '../core/file-storage-manager';
import {OAuthStorageHelper,type UnifiedOAuthStorage,type UserOAuthSession} from '../core/oauth-storage-schema';
import {createAccountServerController,type NativeAccountSession} from '../../../../../host-setup-shared/src/account-server/controller';
import {readAccountServerSelection,writeAccountServerSelection} from './account-server-state';
export function applicationSessionCredential(origin: string, value: {sessionId: string; csrfToken: string; expiresAt: string}): string {
 return 'aglit-session-v1.'+Buffer.from(JSON.stringify({origin,session:value.sessionId,csrf:value.csrfToken,expiresAt:value.expiresAt})).toString('base64url');
}

export async function accountLoginComputerId(): Promise<string> {
 const { container } = await import('tsyringe');
 const { RemoteAccessService } = await import('../remote/remote-access-service');
 return container.resolve(RemoteAccessService).getRegisteredDeviceId();
}

const renewalTimers=new Map<string,ReturnType<typeof setInterval>>();
/** Hosted Google account sessions last 24h; keep the current one renewed (sliding) while it is valid. */
function keepApplicationSessionRenewed(storage: FileStorageManager, session: UserOAuthSession) {
 if(session.user.provider!=='google'||!session.tokens.refreshToken||session.tokens.accessToken.startsWith('aglit-session-v1.'))return;
 const renew=()=>void import('../../routers/user-oauth-router')
  .then(({UserOAuthRouter})=>UserOAuthRouter.renewPublicApiSessionIfDue(storage)).catch(()=>undefined);
 if(!renewalTimers.has(storage.userDataPath)){const timer=setInterval(renew,15*60*1000);timer.unref?.();renewalTimers.set(storage.userDataPath,timer);}
 if(Date.parse(session.session.expiresAt)-Date.now()<12*60*60*1000)renew();
}

/** Account API authorization is independent of Google/provider integration tokens.
 * Keep legacy hosted sessions on the original default server; selected account
 * servers always require their explicit persisted origin binding. */
export async function currentApplicationAuthorization(storage: FileStorageManager) {
 const data=await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY,'sessions');
 const session=data&&OAuthStorageHelper.getExplicitCurrentSession(data);
 if(!session?.session.isActive || !Number.isFinite(Date.parse(session.session.expiresAt)) || Date.parse(session.session.expiresAt)<=Date.now())return null;
 const account=session.publicApiSession, selected=readAccountServerSelection().origin;
 const origin=new URL(selected ?? getDefaultPublicApiBaseUrl()).origin;
 if(selected&&account?.origin!==selected || account?.origin&&account.origin!==origin)return null;
 if(!account?.sessionId?.trim() || !account.csrfToken?.trim())return null;
 keepApplicationSessionRenewed(storage,session);
 if(!account.origin){
  const host=new URL(origin).hostname;
  const originalSource=process.env.NODE_ENV==='development'&&['console.aglit.app','console.aglit.test','app.localhost','localhost','127.0.0.1'].includes(host)&&
   Boolean(require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment());
  if(selected || !isProductionAppHostname(host)&&!isHostedEnvironmentAppHostname(host)&&!originalSource)return null;
 }
 const credentials={sessionId:account.sessionId.trim(),csrfToken:account.csrfToken.trim(),expiresAt:session.session.expiresAt};
 return {session,origin,credentials,token:applicationSessionCredential(origin,credentials)};
}

let lastSessionRejection = '';
/** The message a signed-out computer shows: the account server's reason when it gave one. */
export async function accountSessionRejectionMessage(response: Response): Promise<string> {
 const body = await response.clone().json().catch(() => null) as {code?: unknown; reason?: unknown; message?: unknown; at?: unknown} | null;
 const reason = body?.code === 'account_session_rejected' && typeof body.reason === 'string' ? body.reason : 'unknown';
 const message = reason !== 'unknown' && typeof body?.message === 'string'
  ? body.message + ' Sign in again.' : 'Aglit account session expired. Sign in again.';
 if (lastSessionRejection !== reason) {
  lastSessionRejection = reason;
  console.warn('[AccountSession] Account server rejected this computer\'s sign-in', {reason, at: typeof body?.at === 'string' ? body.at : undefined});
 }
 return message;
}

export async function requireApplicationAuthorization(storage: FileStorageManager) {
 const authorization=await currentApplicationAuthorization(storage);
 if (!authorization?.session.user.id || !authorization.session.user.email)
  throw Object.assign(Error('Aglit account session expired. Sign in again.'), {status: 401});
 return authorization;
}

/** Email one-time-code sign-in performed by this runtime against Aglit's own
 * account server, so the session lands in this computer, not in a browser or an
 * outer app. A selected company account server keeps its own providers. */
export async function localEmailSignIn(storage: FileStorageManager, input: unknown) {
 const development = require('../../../../shared/computer-use-development.cjs');
 const source = development.readComputerUseDevelopment();
 const url = new URL(getPublicApiBaseUrl());
 const origin = url.origin;
 const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
   source?.profile === storage.userDataPath && development.resolveComputerUseDevelopmentPublicOrigin() === origin;
 const hosted = url.protocol === 'https:' && (['console.aglit.app', 'dev.aglit.ai'].includes(url.hostname) ||
   isProductionAppHostname(url.hostname) || isHostedEnvironmentAppHostname(url.hostname));
 if (readAccountServerSelection().origin || !loopback && !hosted) {
  return { available: false, ok: false };
 }
 if (input === null) return { available: true, ok: true };
 const { email, code, signupDeclaration } = (input ?? {}) as { email?: unknown; code?: unknown; signupDeclaration?: unknown };
 if (typeof email !== 'string' || email.length > 254 ||
     (code !== undefined && (typeof code !== 'string' || !/^\d{6}$/.test(code)))) {
  return { available: true, ok: false, message: 'Enter a valid email and verification code.' };
 }
 const normalizedEmail = email.trim().toLowerCase();
 const endpoint = code === undefined ? 'request-code' : 'verify-code';
 const response = await fetch(origin + '/auth/email/' + endpoint, {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
  headers: { 'Content-Type': 'application/json', Origin: origin },
  body: JSON.stringify(code === undefined ? { email: normalizedEmail } :
    { email: normalizedEmail, code, ...(signupDeclaration === 'age-and-terms-2026-12-14' ? { signupDeclaration } : {}), computerId: await accountLoginComputerId() }),
 });
 const json = await response.json().catch(() => null);
 const fields: Record<string, unknown> = json && typeof json === 'object' ? { ...json } : {};
 if (!response.ok) {
  return { available: true, ok: false,
   message: typeof fields.message === 'string' ? fields.message : 'Email sign-in failed.' };
 }
 if (code === undefined) return { available: true, ok: true };
 const user: Record<string, unknown> = fields.user && typeof fields.user === 'object' ? { ...fields.user } : {};
 if (response.status !== 201 || fields.authMethod !== 'email_code' || user.email !== normalizedEmail ||
     typeof user.id !== 'string' || !user.id || typeof user.userId !== 'string' ||
     typeof fields.sessionId !== 'string' || !fields.sessionId || typeof fields.csrfToken !== 'string' ||
     !fields.csrfToken || typeof fields.expiresAt !== 'string' || !(Date.parse(fields.expiresAt) > Date.now()) ||
     readAccountServerSelection().origin || new URL(getPublicApiBaseUrl()).origin !== origin) {
  throw Error('Email sign-in did not return a valid account session.');
 }
 const now = new Date().toISOString();
 const { sessionId, csrfToken, expiresAt } = fields;
 const credential = applicationSessionCredential(origin, { sessionId, csrfToken, expiresAt });
 const session: UserOAuthSession = {
  sessionId,
  user: {
   id: user.id, userId: user.userId, email: normalizedEmail,
   firstName: String(user.firstName ?? ''), lastName: String(user.lastName ?? ''),
   provider: 'email', providerId: user.id,
  },
  tokens: { accessToken: credential, tokenType: 'Bearer', scopes: [], expiresAt },
  publicApiSession: { origin, sessionId, csrfToken },
  session: { isActive: true, createdAt: now, lastActivity: now, expiresAt },
 };
 const data = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions') ??
  OAuthStorageHelper.createEmptyStorage();
 await storage.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', OAuthStorageHelper.addSession(data, session));
 return { available: true, ok: true };
}
/** The local window's Email sign-in (main.ts IPC). */
export const localDevEmailSignIn = localEmailSignIn;

const controllers=new Map<string,ReturnType<typeof createAccountServerController>>();
export function accountServerController(storage:FileStorageManager){
 let controller=controllers.get(storage.userDataPath);if(controller)return controller;
 controller=createAccountServerController({
  openAuthorization:async url=>{const command=process.platform==='darwin'?'open':process.platform==='win32'?'rundll32':'xdg-open';const args=process.platform==='win32'?['url.dll,FileProtocolHandler',url]:[url];await new Promise<void>((resolve,reject)=>{const child=spawn(command,args,{stdio:'ignore',windowsHide:true});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('Unable to open company sign-in')));});},
  persistentNativeSession:true,
  computerId: accountLoginComputerId,
  defaultOrigin:new URL(getDefaultPublicApiBaseUrl()).origin,allowLoopback:process.env.AGLIT_ACCOUNT_ALLOW_LOOPBACK_HTTP==='1',
  read:async()=>readAccountServerSelection(),
  hasAccount:async()=>{
   const authorization=await currentApplicationAuthorization(storage);
   if(!authorization)return false;
   const {createBearerAuthHeaders,createDesktopPublicApiClient}=await import('../../utils/public-api-client');
   const response=await createDesktopPublicApiClient().request('/users/me',{},{
    headers:createBearerAuthHeaders(authorization.token),signal:AbortSignal.timeout(7000),
   });
   await response.body?.cancel();
   return response.status!==401;
  },
  user:async()=>{
   const authorization=await currentApplicationAuthorization(storage);
   return authorization ? {email:authorization.session.user.email} : null;
  },
  save:async state=>{const {container}=await import('tsyringe');const {RemoteAccessService}=await import('../remote/remote-access-service');const previous=readAccountServerSelection();const defaultOrigin=new URL(getDefaultPublicApiBaseUrl()).origin;if((previous.origin??defaultOrigin)!==(state.origin??defaultOrigin)||previous.workerIdentityPublicKey&&previous.workerIdentityPublicKey!==state.workerIdentityPublicKey)await container.resolve(RemoteAccessService).prepareAccountServerChange();const data=await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY,'sessions');if(data){for(const session of Object.values(data.userSessions))session.session.isActive=false;await storage.put(OAuthStorageHelper.STORAGE_KEY,'sessions',data);}writeAccountServerSelection(state);},
  random:()=>randomBytes(32).toString('base64url'),challenge:async value=>createHash('sha256').update(value).digest('base64url'),
  saveSession:async(origin:string,value:NativeAccountSession)=>{
   if(readAccountServerSelection().origin!==origin)throw Error('Account server changed');
   const data=await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY,'sessions')??OAuthStorageHelper.createEmptyStorage();
   const credential=applicationSessionCredential(origin,value);
   const session:UserOAuthSession={sessionId:value.sessionId,user:{id:String(value.user.id),userId:String(value.user.userId??value.user.id),email:String(value.user.email),firstName:String(value.user.firstName??''),lastName:String(value.user.lastName??''),provider:'oidc',providerId:String(value.user.id)},tokens:{accessToken:credential,tokenType:'Bearer',scopes:[],expiresAt:value.expiresAt},publicApiSession:{origin,sessionId:value.sessionId,csrfToken:value.csrfToken},session:{isActive:true,createdAt:new Date().toISOString(),lastActivity:new Date().toISOString(),expiresAt:value.expiresAt}};
   await storage.put(OAuthStorageHelper.STORAGE_KEY,'sessions',OAuthStorageHelper.addSession(data,session));
   void import('../provider/codex-memory-backend-server')
    .then(({ensureCodexNativeMemoryBackend})=>ensureCodexNativeMemoryBackend(storage)).catch(()=>undefined);
  },
 });controllers.set(storage.userDataPath,controller);return controller;
}
