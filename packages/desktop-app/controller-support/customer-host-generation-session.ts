import type {BrowserWindow,Session} from 'electron';
import {createHash} from 'node:crypto';
import {CUSTOMER_HOST_CONSOLE_ORIGIN} from '../../host-setup-shared/src/contracts/customer-host-console';
import {hostGenerationDenied,parseHostGenerationSession,type HostGenerationCookie,type HostGenerationSession,type HostConsoleAccount} from './customer-host-generation-contract';

// Console's cookie login is distinct from device-scoped remote session storage.
// Only these existing login cookies cross the admitted original parent's pipe;
// no localStorage, IndexedDB, device keys, identity claims or new grants do.
const names=new Set(['aglit_session_id','aglit_csrf_token','aglit_access_token','aglit_refresh_token','aglit_access_token_expires_at']);
const accountScript=String.raw`(async()=>{const abort=new AbortController();const timer=setTimeout(()=>abort.abort(),10000);try{const r=await fetch('/api/users/me',{method:'GET',credentials:'include',cache:'no-store',redirect:'error',signal:abort.signal});if(r.url!==location.origin+'/api/users/me'||r.redirected)return null;if(r.status===401)return {accountState:'signed-out'};if(r.status!==200||!r.headers.get('content-type')?.includes('application/json'))return null;if(!r.body)return null;const reader=r.body.getReader(),chunks=[];let size=0;for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536){await reader.cancel();return null;}chunks.push(part.value);}const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);const id=JSON.parse(text)?.user?.id;if(typeof id!=='string'||id.length<1||id.length>256)return null;const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('signed-in\0'+id));return {accountState:'signed-in',accountSha256:Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')};}catch{return null;}finally{clearTimeout(timer);}})()`;
export async function hostConsoleAccount(window:BrowserWindow):Promise<HostConsoleAccount>{
  if(window.isDestroyed()||new URL(window.webContents.getURL()).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)throw hostGenerationDenied();
  const frame=window.webContents.mainFrame,processId=frame.processId;
  const value:unknown=await window.webContents.executeJavaScript(accountScript,false);
  if(window.isDestroyed()||window.webContents.mainFrame!==frame||frame.processId!==processId||new URL(frame.url).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN||!value||typeof value!=='object'||Array.isArray(value))throw hostGenerationDenied();
  const state=value as Record<string,unknown>;
  if(Object.keys(state).join(',')==='accountState'&&state.accountState==='signed-out')return{accountState:'signed-out',accountSha256:createHash('sha256').update('aglit-console:signed-out:v1').digest('hex')};
  if(Object.keys(state).sort().join(',')!=='accountSha256,accountState'||state.accountState!=='signed-in'||typeof state.accountSha256!=='string'||!/^[a-f0-9]{64}$/.test(state.accountSha256))throw hostGenerationDenied();
  return {accountState:'signed-in',accountSha256:state.accountSha256};
}
export async function hostConsoleSession(window:BrowserWindow,requestId:string,capability:string,account:HostConsoleAccount):Promise<HostGenerationSession>{
  if(JSON.stringify(await hostConsoleAccount(window))!==JSON.stringify(account))throw hostGenerationDenied();
  const cookies:HostGenerationCookie[]=[];
  for(const cookie of account.accountState==='signed-out'?[]:await window.webContents.session.cookies.get({url:CUSTOMER_HOST_CONSOLE_ORIGIN+'/api/users/me'})){
    if(!names.has(cookie.name))continue;
    // A partitioned credential cannot silently lose its original partition.
    if(cookie.secure!==true||typeof cookie.hostOnly!=='boolean'||typeof cookie.httpOnly!=='boolean'||Object.hasOwn(cookie,'partitionKey'))throw hostGenerationDenied();
    cookies.push({name:cookie.name,value:cookie.value,domain:cookie.domain!,path:cookie.path!,hostOnly:cookie.hostOnly===true,secure:true,httpOnly:cookie.httpOnly===true,sameSite:cookie.sameSite??'unspecified',...(cookie.expirationDate===undefined?{}:{expirationDate:cookie.expirationDate})});
  }
  if(JSON.stringify(await hostConsoleAccount(window))!==JSON.stringify(account))throw hostGenerationDenied();
  const packet=parseHostGenerationSession({kind:'aglit-host-generation-session-v1',requestId,capability,...account,cookies});
  if(Buffer.byteLength(JSON.stringify(packet))>65536)throw hostGenerationDenied();return packet;
}
export async function restoreHostConsoleSession(session:Session,packet:HostGenerationSession):Promise<void>{
  parseHostGenerationSession(packet);
  // The generation owns a fresh private Chromium directory; unknown existing
  // auth state is never merged with the incumbent account.
  if((await session.cookies.get({url:CUSTOMER_HOST_CONSOLE_ORIGIN+'/api/users/me'})).some(cookie=>names.has(cookie.name)))throw hostGenerationDenied();
  for(const cookie of packet.cookies){
    await session.cookies.set({url:CUSTOMER_HOST_CONSOLE_ORIGIN+'/api/users/me',name:cookie.name,value:cookie.value,path:cookie.path,...(cookie.hostOnly?{}:{domain:cookie.domain}),secure:true,httpOnly:cookie.httpOnly,sameSite:cookie.sameSite,...(cookie.expirationDate===undefined?{}:{expirationDate:cookie.expirationDate})});
  }
  // SameSite/domain/path/expiry remain unchanged. The actual renderer must next
  // authenticate /api/users/me before this copied state can count as readiness.
  for(const cookie of packet.cookies)cookie.value='';packet.cookies.length=0;
}
