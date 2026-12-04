import { createPublicApiClient } from '@aglit-ai/public-api-client';
import {discoverAccountLoginProviders} from './discovery';
export type AccountServerProvider={id:string;displayName:string;protocol:'oidc'|'native';iconUrl?:string};
export type AccountServerSelection={origin:string|null;revision:string;workerIdentityPublicKey?:string};
export type NativeAccountSession={sessionId:string;csrfToken:string;user:Record<string,unknown>;expiresAt:string};
export type AccountServerAction={action:'get_account_server'|'inspect_account_server'|'set_account_server'|'sign_in_account_server';server_url?:string;provider_id?:string};
export function accountServerOrigin(input:string,allowLoopback=false){
 const value=input.trim();const url=new URL(value.includes('://')?value:'https://'+value);
 if(url.username||url.password||url.search||url.hash||url.pathname!=='/'||url.protocol!=='https:'&&!(allowLoopback&&url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('Enter an HTTPS server address without a path, query, or credentials.');
 return url.origin;
}
async function withAccountRequestTimeout<T>(request:(signal:AbortSignal)=>Promise<T>):Promise<T>{
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
 try{return await request(controller.signal);}finally{clearTimeout(timer);}
}
const clientFor = (origin: string, credentials: RequestCredentials) =>
 createPublicApiClient({baseUrl:origin,credentials,fetch:(input,init)=>fetch(input,{...init,credentials,redirect:'error'})});
export function createAccountServerController(adapter:{
 openAuthorization?(url:string):Promise<void>;
 read():Promise<AccountServerSelection>;save(value:AccountServerSelection):Promise<void>;hasAccount():Promise<boolean>;
 hasAccountSession?():Promise<boolean>;
 user():Promise<{email:string}|null>;saveSession(origin:string,session:NativeAccountSession):Promise<void>;
 random():string;challenge(verifier:string):Promise<string>;defaultOrigin:string;computerId?():Promise<string>;persistentNativeSession?:boolean;allowBrowserSession?(origin:string):boolean;allowLoopback?:boolean;restartRequired?:boolean|(()=>boolean);
}){
 let pending=false,error:string|null=null,active=0;const billing=new Map<string,boolean>();
 async function discover(value:string){
  const origin=accountServerOrigin(value,adapter.allowLoopback);
  const data=await discoverAccountLoginProviders(origin);
  if(data.version!==1||data.deploymentMode!=='self-hosted'||!Array.isArray(data.providers)||data.providers.length>16)throw Error('This endpoint is not an Aglit self-hosted server.');
  const providers:AccountServerProvider[]=data.providers.filter((p:any)=>p.protocol==='oidc'||p.protocol==='native'&&['google','apple'].includes(p.id)).map((p:any)=>{
   if(typeof p.id!=='string'||!/^[a-z][a-z0-9-]{0,47}$/.test(p.id)||typeof p.displayName!=='string'||!p.displayName.trim()||p.displayName.length>80)throw Error('Invalid sign-in provider metadata.');
   let iconUrl:string|undefined;if(p.iconUrl!==undefined){const u=new URL(p.iconUrl);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)throw Error('Invalid provider icon.');iconUrl=u.href;}
   return {id:p.id,displayName:p.displayName,protocol:p.protocol as 'oidc'|'native',...(iconUrl?{iconUrl}:{})};
  });
  if(!providers.length||new Set(providers.map(p=>p.id)).size!==providers.length)throw Error('The server has no supported company sign-in provider.');
  const workerIdentityPublicKey=data.workerIdentityPublicKey;
  if(typeof workerIdentityPublicKey!=='string'||workerIdentityPublicKey.length<256||workerIdentityPublicKey.length>8192||!/^[A-Za-z0-9+/]+={0,2}$/.test(workerIdentityPublicKey))throw Error('This server does not advertise a valid request-signing key. Update the server.');
  billing.set(origin,data.billing?.enabled===true);return {origin,providers,billingEnabled:data.billing?.enabled===true,workerIdentityPublicKey,browserAccountSession:data.capabilities?.browserAccountSession===true};
 }
 async function run(args:AccountServerAction,options:{openBrowser?:boolean}={}){
  if(!args||Object.keys(args).some(k=>!['action','server_url','provider_id'].includes(k)))throw Error('Invalid account server action.');
  const selected=await adapter.read();
  if(args.action==='get_account_server')return {action:args.action,success:true,origin:selected.origin??adapter.defaultOrigin,custom:Boolean(selected.origin),billingEnabled:selected.origin?billing.get(selected.origin)??false:true,user:await adapter.user(),pending,error,restartRequired:typeof adapter.restartRequired==='function'?adapter.restartRequired():adapter.restartRequired??false};
  if(args.action==='inspect_account_server'){
   if(typeof args.server_url!=='string'||args.provider_id!==undefined)throw Error('Server address required.');
   return {action:args.action,success:true,...await discover(args.server_url)};
  }
  if(args.action==='set_account_server'){
   if(typeof args.server_url!=='string'||args.provider_id!==undefined)throw Error('Server address required.');
   if(await adapter.hasAccount())throw Error('Sign out before changing the account server.');
   // The default server entered by address is still the default, not a company
   // server: storing it as one rejects every ordinary hosted session and turns
   // off email-code sign-in until the selection is cleared.
   const discovered=args.server_url.trim()?await discover(args.server_url):null;
   const next=discovered&&discovered.origin!==adapter.defaultOrigin?discovered:null;
   const current=await adapter.read();if(current.revision!==selected.revision)throw Error('Account server changed; try again.');
   active++;pending=false;error=null;
   await adapter.save({origin:next?.origin??null,revision:adapter.random(),...(next?{workerIdentityPublicKey:next.workerIdentityPublicKey}:{})});
   return {action:args.action,success:true,origin:next?.origin??adapter.defaultOrigin,custom:Boolean(next),providers:next?.providers??[],billingEnabled:next?.billingEnabled??true,restartRequired:typeof adapter.restartRequired==='function'?adapter.restartRequired():adapter.restartRequired??false};
  }
  if(args.action!=='sign_in_account_server'||typeof args.provider_id!=='string'||args.server_url!==undefined||!selected.origin)throw Error('Select a company server and sign-in provider first.');
  const providerId=args.provider_id;
  if(pending)throw Error('Sign-in is already in progress.');
  // Browser cookies can outlive the selected installation's tab-scoped session.
  // Keep the broader account guard for server changes, but allow session recovery.
  if(await (adapter.hasAccountSession?.()??adapter.hasAccount()))throw Error('Already signed in.');
  const discovery=await discover(selected.origin);if(discovery.workerIdentityPublicKey!==selected.workerIdentityPublicKey)throw Error('Server signing key changed. Sign out and select the server again.');if(!discovery.providers.some(p=>p.id===providerId))throw Error('The sign-in provider is no longer available.');
  const verifier=adapter.random(),challenge=await adapter.challenge(verifier);
  const browserSession = discovery.browserAccountSession && adapter.allowBrowserSession?.(selected.origin) === true;
  const client = clientFor(selected.origin, browserSession ? 'include' : 'omit');
  const computerId = browserSession ? undefined : await adapter.computerId?.();
  const started=await withAccountRequestTimeout(signal=>client.invoke('/auth/native/start',{providerId,codeChallenge:challenge,
   ...(browserSession?{browserSession:true}:{}),...(computerId?{computerId}:{})},{
   signal,...(adapter.persistentNativeSession?{headers:{'X-Aglit-Native-Session':'persistent-v1'}}:{})
  }));
  const destination=new URL(started.authorizationUrl);if(typeof started.requestId!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(started.requestId)||!Number.isFinite(Date.parse(started.expiresAt))||Date.parse(started.expiresAt)<=Date.now()||Date.parse(started.expiresAt)>Date.now()+360000||destination.origin!==selected.origin||destination.pathname!=='/auth/providers/'+providerId+'/start'||destination.searchParams.get('native_request')!==started.requestId)throw Error('Invalid sign-in destination.');
  if(adapter.openAuthorization&&options.openBrowser!==false)await adapter.openAuthorization(destination.href);
  pending=true;error=null;const generation=++active;
  void (async()=>{
   try{
    while(Date.now()<Date.parse(started.expiresAt)&&generation===active){
     await new Promise(resolve=>setTimeout(resolve,1500));
     if((await adapter.read()).revision!==selected.revision)throw Error('Account server changed during sign-in.');
     const session=await withAccountRequestTimeout(async signal=>{
      const response=await client.request('/auth/native/exchange',{requestId:started.requestId,codeVerifier:verifier},{signal});
      if(response.status===202)return null;
      if(!response.ok)throw Error('Company sign-in expired or could not be completed.');
      return await response.json() as NativeAccountSession;
     });
     if(session===null)continue;
     if(typeof session.sessionId!=='string'||!session.sessionId||typeof session.csrfToken!=='string'||!session.csrfToken||!session.user||typeof session.user.email!=='string'||!Number.isFinite(Date.parse(session.expiresAt))||Date.parse(session.expiresAt)<=Date.now())throw Error('The server returned an invalid account session.');
     if(generation!==active||(await adapter.read()).revision!==selected.revision)throw Error('Account server changed during sign-in.');
     await adapter.saveSession(selected.origin!,session);return;
    }
    throw Error('Company sign-in expired. Try again.');
   }catch(e){if(generation===active)error='Company sign-in could not complete. Please try again.';}
   finally{if(generation===active)pending=false;}
  })();
  return {action:args.action,success:true,origin:selected.origin,authorizationUrl:destination.href,pending:true};
 }
 return {run};
}
