const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),assert=require('node:assert/strict');
const esbuild=require('esbuild');
const root=path.resolve(__dirname,'../../../../..'),file=root+'/packages/desktop-app/api/src/routers/user-oauth-router.ts';
let exchanges=[];let exchangeResponse=()=>new Response('{}', {status:401});const values=new Map();
const context={module:{exports:{}},exports:{},process,Buffer,URL,URLSearchParams,AbortSignal,Date,console:{log(){},warn(){},error(){}},__dirname:path.dirname(file),require(name){
 if(['crypto','fs','path'].includes(name))return require(name);
 if(name.endsWith('/remote-config'))return {getAppBaseUrl:()=> 'https://console.aglit.ai'};
 if(name==='tsyringe')return {injectable:()=>x=>x,inject:()=>()=>{}};
 if(name.endsWith('/desktop-oauth-callback.cjs'))return require(root+'/packages/host-setup-shared/src/contracts/desktop-oauth-callback.cjs');
 if(name.includes('oauth-storage-schema'))return {OAuthStorageHelper:{STORAGE_KEY:'oauth'}};
 if(name.includes('public-api-client'))return {createDesktopPublicApiClient:()=>({request:async(route,body)=>{exchanges.push({route,body});return exchangeResponse()}})};
 return {};
}};context.exports=context.module.exports;vm.runInNewContext(esbuild.transformSync(fs.readFileSync(file,'utf8'),{loader:'ts',format:'cjs',tsconfigRaw:{compilerOptions:{experimentalDecorators:true}}}).code,context,{filename:file});
const Router=context.module.exports.UserOAuthRouter;const router=Object.create(Router.prototype);router.storageManager={get:async(n,k)=>values.get(n+':'+k),put:async(n,k,v)=>values.set(n+':'+k,v)};
function response(){return {statusCode:200,status(n){this.statusCode=n;return this},json(v){this.body=v;return this},setHeader(){},send(v){this.body=v;return this}}}
require('node:test').test('native OAuth attempts bind provider, redirect, issuer, denial and expiry',async()=>{const priorPort=process.env.SERVER_PORT;process.env.SERVER_PORT='57407';let res=response();await router.getGoogleAuthUrl({query:{}},res);assert.equal(res.statusCode,200);const url=new URL(res.body.authUrl),state=url.searchParams.get('state');assert.equal(url.searchParams.get('redirect_uri'),'https://console.aglit.ai/oauth/callback');assert.equal(state.split('::')[0].length,43);assert.equal(state.split('::')[2],'google');
let facebook=response();await router.getFacebookAuthUrl({query:{}},facebook);assert.equal(facebook.statusCode,200);const facebookUrl=new URL(facebook.body.authUrl);assert.equal(facebookUrl.hostname,'www.facebook.com');assert.equal(facebookUrl.searchParams.get('redirect_uri'),'https://console.aglit.ai/oauth/callback');assert.equal(facebookUrl.searchParams.get('state').split('::')[2],'facebook');
let r=response();await router.handleFacebookCallback({query:{state,code:'fixture'}},r);assert.equal(r.statusCode,400);assert.equal(exchanges.length,0);
r=response();await router.handleGoogleCallback({query:{state,code:'fixture',iss:'https://evil.invalid'}},r);assert.equal(r.statusCode,400);assert.equal(exchanges.length,0);
r=response();await router.handleGoogleCallback({query:{state,code:'fixture'}},r);assert.equal(exchanges.length,1);assert.equal(exchanges[0].body.redirectUri,url.searchParams.get('redirect_uri'));
r=response();await router.handleGoogleCallback({query:{state,error:'access_denied'}},r);assert.equal(r.statusCode,400);assert.equal(await router.getOAuthRequestSession(state),null);
await router.storeOAuthRequestSession({state:'expired',provider:'microsoft',createdAt:new Date(Date.now()-16*60000)});assert.equal(await router.getOAuthRequestSession('expired'),null);
r=response();await router.handleAppleCallback({body:{idToken:'fixture'}},r);assert.equal(r.statusCode,400);assert.equal(exchanges.length,1);
if(priorPort===undefined)delete process.env.SERVER_PORT;else process.env.SERVER_PORT=priorPort;});

require('node:test').test('Apple callback rejects malformed server identities and session IDs before storing a login', async()=>{
 for(const patch of [{userId:undefined},{userId:''},{userId:{}},{id:42},{email:42}]){
  const state=require('node:crypto').randomUUID();
  await router.storeOAuthRequestSession({state,provider:'apple',createdAt:new Date()});
  exchangeResponse=()=>Response.json({user:{id:'provider-user',userId:'account-user',email:'fixture@example.invalid',firstName:'Fixture',lastName:'User',...patch},sessionId:'server-session'});
  const res=response();
  await router.handleAppleCallback({body:{state,idToken:'fixture'}},res);
  assert.equal(res.statusCode,500);
  assert.equal(res.body.error,'Invalid response from authentication server');
 }
 for(const sessionId of [undefined,'',{}]){
  const state=require('node:crypto').randomUUID();
  await router.storeOAuthRequestSession({state,provider:'apple',createdAt:new Date()});
  exchangeResponse=()=>Response.json({user:{id:'provider-user',userId:'account-user',email:'fixture@example.invalid'},sessionId});
  const res=response();
  await router.handleAppleCallback({body:{state,idToken:'fixture'}},res);
  assert.equal(res.statusCode,500);
  assert.equal(res.body.error,'Invalid response from authentication server');
 }
 exchangeResponse=()=>new Response('{}',{status:401});
});
