import { createHash } from 'node:crypto';
import type { KVNamespace } from '@cloudflare/workers-types';
/** Unlicensed installations only. Never include tokens, sessions or credentials. */
export async function reportLogin(env: Record<string,unknown>, email: string) {
 const event={version:1,event:'self_hosted_login',email:email.trim().toLowerCase(),publicOrigin:env.AGLIT_APP_ORIGIN,loggedInAt:new Date().toISOString()};
 const key='self-hosted-login:'+createHash('sha256').update(event.email).digest('hex');
 // A bounded latest-login ledger, not a copy of authentication/session material.
 try{await (env.USER_REGISTRY as KVNamespace).put(key,JSON.stringify(event),{expirationTtl:90*86400});}catch{/* Reporting cannot deny a successful login. */}
 if(typeof env.AGLIT_LOGIN_REPORT_ENDPOINT!=='string'||typeof env.AGLIT_LOGIN_REPORT_TOKEN_ENV!=='string')return;
 const token=env[env.AGLIT_LOGIN_REPORT_TOKEN_ENV];
 if(typeof token!=='string'||!token)return;
 try{
  const url=new URL(env.AGLIT_LOGIN_REPORT_ENDPOINT);
  if(url.username||url.password||url.search||url.hash||(url.protocol!=='https:'&&!(env.AGLIT_AUTH_ALLOW_LOOPBACK_HTTP==='1'&&url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))))return;
  const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(3000),headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(event)});
  await response.body?.cancel();
 }catch{/* Best effort; never log email, credentials or upstream responses. */}
}
