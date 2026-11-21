import test from 'node:test';
import assert from 'node:assert/strict';
import {Hono} from 'hono';
import {createAuthorizedRemoteMiddleware,getAuthorizedRemoteContext,type RemotePrincipal} from './authorized-context';
const principal:RemotePrincipal={kind:'human',user:{id:'owner',registeredUserId:'owner',email:'owner@example.invalid'} as never,actor:{id:'owner',email:'owner@example.invalid'},mechanism:'session',transport:'cookie',csrfValidated:true};
function fixture(){
 const app=new Hono();let dispatched=0;
 app.use('*',createAuthorizedRemoteMiddleware({authenticate:async()=>principal,authorize:async(c,inputs)=>{
  if(inputs.target.deviceId==='retired-dev'||inputs.credentials.remoteSessionToken==='retired-session')return c.json({error:'device_forbidden'},403);
  return {deviceId:inputs.target.deviceId,workspaceId:null,selectedDevice:null,selectedRecord:null,visibleDevices:[],allowedDeviceIds:[]};
 }}));
 app.get('*',c=>{dispatched++;return c.json({deviceId:getAuthorizedRemoteContext(c).deviceId});});return {app,get dispatched(){return dispatched;}};
}
test('signed-in app root recovers a retired device cookie without removing account authentication',async()=>{
 for(const pathname of ['/','/remote-access']) for(const method of ['GET','HEAD']){
  const f=fixture(),response=await f.app.request('https://console.aglit.ai'+pathname,{method,headers:{accept:'text/html','sec-fetch-dest':'document',cookie:'aglit_session_id=account-session; aglit_chat_device_id=retired-dev'}});
  assert.equal(response.status,302);assert.equal(response.headers.get('location'),pathname);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(f.dispatched,0);
  const cleared=response.headers.getSetCookie();assert.ok(cleared.some(v=>v.startsWith('aglit_chat_device_id=;')&&v.includes('Max-Age=0')));assert.ok(cleared.every(v=>!v.startsWith('aglit_session_id=')));
  const recovered=await f.app.request('https://console.aglit.ai'+pathname,{headers:{accept:'text/html',cookie:'aglit_session_id=account-session'}});assert.equal(recovered.status,200);assert.equal((await recovered.json()).deviceId,null);
 }
});
test('explicit device navigation, APIs and explicit session claims retain their authorization failure',async()=>{
 for(const pathname of ['/desktop?deviceId=retired-dev','/?deviceId=retired-dev','/remote-access/api/auth','/?remoteSession=retired-session']){
  const f=fixture(),response=await f.app.request('https://console.aglit.ai'+pathname,{headers:{accept:'text/html','sec-fetch-dest':'document',cookie:'aglit_session_id=account-session; aglit_chat_device_id=retired-dev'}});assert.equal(response.status,403);assert.deepEqual(await response.json(),{error:'device_forbidden'});assert.equal(response.headers.get('set-cookie'),null);assert.equal(f.dispatched,0);
 }
 const valid=fixture(),response=await valid.app.request('https://console.aglit.ai/',{headers:{accept:'text/html',cookie:'aglit_session_id=account-session; aglit_chat_device_id=current-device'}});assert.equal(response.status,200);assert.equal((await response.json()).deviceId,'current-device');assert.equal(response.headers.get('set-cookie'),null);
});

test('local development and production recover cookie hints through the same boundary',async()=>{
 for(const url of ['https://console.aglit.ai/remote-access','http://localhost:50100/remote-access']){
  const f=fixture(),response=await f.app.request(url,{headers:{accept:'text/html',cookie:'aglit_session_id=account-session; aglit_remote_session=retired-session'}});assert.equal(response.status,302);assert.equal(response.headers.get('location'),'/remote-access');assert.ok(response.headers.getSetCookie().some(v=>v.startsWith('aglit_remote_session=; Path=/remote-access;')));assert.equal(response.headers.getSetCookie().every(v=>v.includes(' Secure;')),url.startsWith('https:'));
 }
});

test('canonical device pages always pass through the remote authentication boundary',async()=>{
 for(const origin of ['https://console.aglit.ai','https://console.aglit.app']){
  const valid=fixture();
  const allowed=await valid.app.request(origin+'/desktop?deviceId=current-device',{headers:{accept:'text/html'}});
  assert.equal(allowed.status,200);assert.equal(valid.dispatched,1);
  assert.equal((await allowed.json()).deviceId,'current-device');
  const denied=fixture();
  const forbidden=await denied.app.request(origin+'/desktop?deviceId=retired-dev',{headers:{accept:'text/html'}});
  assert.equal(forbidden.status,403);assert.equal(denied.dispatched,0);
  let authenticated=0,authorized=0,dispatched=0;
  const app=new Hono();
  app.use('*',createAuthorizedRemoteMiddleware({
   authenticate:async c=>{authenticated++;return c.json({error:'authentication_required'},401);},
   authorize:async()=>{authorized++;throw Error('Unauthenticated requests cannot be authorized');}
  }));
  app.get('*',c=>{dispatched++;return c.text('unexpected dispatch');});
  const response=await app.request(origin+'/desktop?deviceId=current-device',{headers:{accept:'text/html','sec-fetch-dest':'document'}});
  assert.equal(response.status,302);assert.equal(authenticated,1);assert.equal(authorized,0);assert.equal(dispatched,0);
  assert.ok(response.headers.get('location')?.startsWith('/?login=1&redirectTo='));
 }
});
