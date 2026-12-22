import {isStandaloneServer} from './standaloneServer';
import {getLocalPublicApiOrigin} from '@aglit-ai/types';
import {accountServerOrigin,createAccountServerController,type AccountServerSelection,type NativeAccountSession} from '../../../host-setup-shared/src/account-server/controller';
const SELECTION='aglit.account-server.v1',SESSION='aglit.account-server-session.v1';
let hasAccount=()=>false;let controller:ReturnType<typeof createAccountServerController>|undefined;
export function browserAccountServerSelection():AccountServerSelection{
 if(typeof window==='undefined')return {origin:null,revision:'hosted'};
 const raw=localStorage.getItem(SELECTION);if(!raw)return {origin:null,revision:'hosted'};
 const state=JSON.parse(raw);if(!state||typeof state.revision!=='string'||state.origin!==null&&accountServerOrigin(state.origin,import.meta.env.DEV||isStandaloneServer())!==state.origin)throw Error('Invalid saved account server.');return state;
}
export function browserAccountServerOrigin(){if(typeof window==='undefined'||(window as any).electronAPI?.invoke||(window as any).__AGLIT_BROWSER_NATIVE_SCOPE__||(window as any).__AGLIT_MOBILE_CLIENT__)return null;return browserAccountServerSelection().origin;}
/** Selected installations authenticate with their own session header and CSRF token.
 * Ambient hosted-service cookies must not select a different account session. */
export function browserAccountServerRequestCredentials():RequestCredentials{return browserAccountServerOrigin()?'omit':'include';}
function session(origin:string):NativeAccountSession|null{
 const raw=sessionStorage.getItem(SESSION);if(!raw)return null;
 const value=JSON.parse(raw);if(value.origin!==origin||Date.parse(value.session.expiresAt)<=Date.now())return null;return value.session;
}
export function browserAccountServerHeaders(origin:string):Record<string,string>{
 if(browserAccountServerOrigin()!==origin)throw Error('Account server changed.');const value=session(origin);return value?{'x-aglit-public-chat-session':value.sessionId,'X-AGLIT-CSRF':value.csrfToken}:{};
}
function browserSessionRestoreOrigin(origin: string, page: string): string | null {
 if (!origin.startsWith('https:')) return null;
 return page === origin ||
  origin === 'https://staging.aglit.ai' && page === 'https://console.staging.aglit.ai' ||
  origin === 'https://dev.aglit.ai' && page === 'https://console.dev.aglit.ai' ? page : null;
}

let restoreEpoch = 0;
let restoreAttempt: {revision:string; retryAt:number; result:Promise<NativeAccountSession|null>} | undefined;
async function restoreBrowserSession(origin: string): Promise<NativeAccountSession | null> {
 const existing = session(origin);
 if (existing) return existing;
 const restoreOrigin = browserSessionRestoreOrigin(origin, window.location.origin);
 if (!restoreOrigin) return null;
 const selected = browserAccountServerSelection();
 if (selected.origin !== origin) return null;
 if (restoreAttempt?.revision === selected.revision && restoreAttempt.retryAt > Date.now()) return restoreAttempt.result;
 const epoch = restoreEpoch;
 const result = (async () => {
  try {
   const exchange = (host: string) => fetch(new URL('/auth/native/browser-session', host), {
    method:'POST', credentials:'include', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(8000)
   });
   let response = await exchange(restoreOrigin);
   // The hosted account session cookie can live on the account host alone (for example after the
   // Console host's own cookie expired). The account host accepts only its Console origin, so a
   // refusal on the page host is retried there before every device request goes out unsigned.
   if (response.status === 401 && restoreOrigin !== origin) response = await exchange(origin);
   if (!response.ok) return null;
   const value = await response.json() as NativeAccountSession;
   if (epoch !== restoreEpoch || browserAccountServerSelection().revision !== selected.revision ||
       typeof value.sessionId !== 'string' || !value.sessionId ||
       typeof value.csrfToken !== 'string' || !value.csrfToken || typeof value.user?.email !== 'string' ||
       !(Date.parse(value.expiresAt) > Date.now())) return null;
   sessionStorage.setItem(SESSION, JSON.stringify({origin,session:value}));
   return value;
  } catch { return null; }
 })();
 restoreAttempt = {revision:selected.revision,retryAt:Date.now()+10000,result};
 return result;
}

/** Return the identity from a fresh cookie exchange for the selected account server. */
export async function restoreCurrentBrowserAccountServerSession(): Promise<string | null> {
 const origin = browserAccountServerOrigin();
 if (!origin || session(origin)) return null;
 const restored = await restoreBrowserSession(origin);
 const email = restored?.user.email;
 return browserAccountServerOrigin() === origin && typeof email === 'string'
  ? email.trim().toLowerCase() || null
  : null;
}

export function clearBrowserAccountServerSession(){sessionStorage.removeItem(SESSION);restoreAttempt=undefined;restoreEpoch++;}
/** Adopt only the selected installation's verified account response. */
export function saveBrowserAccountServerSession(origin:string,value:NativeAccountSession){
 if(browserAccountServerOrigin()!==origin)throw Error('Account server changed.');
 if(!value || typeof value.sessionId!=='string' || !value.sessionId || typeof value.csrfToken!=='string' || !value.csrfToken ||
    !value.user || typeof value.user.email!=='string' || !value.user.email || typeof value.expiresAt!=='string' || !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt)<=Date.now())throw Error('Invalid account session.');
 sessionStorage.setItem(SESSION,JSON.stringify({origin,session:value}));dispatchEvent(new Event('aglit-account-server-authenticated'));
}
export function browserAccountServerController(isAuthenticated?:()=>boolean){
 if(isAuthenticated)hasAccount=isAuthenticated;
 if(!controller)controller=createAccountServerController({
  defaultOrigin:isStandaloneServer()?window.location.origin:typeof window==='undefined'?'https://console.aglit.ai':['localhost','127.0.0.1'].includes(window.location.hostname)?getLocalPublicApiOrigin(window.location.hostname):window.location.origin,allowLoopback:import.meta.env.DEV||isStandaloneServer(),read:async()=>browserAccountServerSelection(),
  save:async value=>{clearBrowserAccountServerSession();localStorage.setItem(SELECTION,JSON.stringify(value));dispatchEvent(new Event('aglit-account-server-changed'));},
  hasAccount:async()=>hasAccount(),hasAccountSession:async()=>{const origin=browserAccountServerOrigin();return Boolean(origin&&await restoreBrowserSession(origin));},user:async()=>{const origin=browserAccountServerOrigin();const value=origin?await restoreBrowserSession(origin):null;return value?{email:String(value.user.email)}:null;},
  allowBrowserSession:origin=>Boolean(browserSessionRestoreOrigin(origin, window.location.origin)),
  random:()=>{const bytes=crypto.getRandomValues(new Uint8Array(32));return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');},
  challenge:async verifier=>{const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)));return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');},
  saveSession:async(origin,value)=>saveBrowserAccountServerSession(origin,value),
 });return controller;
}

/** Public app-session transport is bound to the selected installation. Caller
 * headers must never carry a prior Aglit account into a company deployment. */
export function accountServerFetch(origin:string):typeof fetch{return async(input,init)=>{
 if(browserAccountServerOrigin()!==origin||new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url).origin!==origin)throw Error('Account server changed.');
 await restoreBrowserSession(origin);
 const headers=new Headers(init?.headers);for(const name of [...headers.keys()])if(name.toLowerCase().startsWith('x-aglit-')||['authorization','cookie'].includes(name.toLowerCase()))headers.delete(name);
 for(const [name,value]of Object.entries(browserAccountServerHeaders(origin)))headers.set(name,value);
 return fetch(input,{...init,headers,credentials:'omit',redirect:'error'});
};}
