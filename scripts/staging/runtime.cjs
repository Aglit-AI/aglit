#!/usr/bin/env node
'use strict';
// Device-local compiled artifacts only: no source watcher, cloud account or deploy path.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),http=require('node:http');
const {createRequire}=require('node:module');
const ORIGIN='https://staging.aglit.ai';
function privateJson(file){
 const s=fs.lstatSync(file);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077))throw Error('Owner-only staging configuration required: '+path.basename(file));
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function digest(file){return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function manifestAt(directory){
 const manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
 if(manifest.version!==1||manifest.origin!==ORIGIN||!/^([a-f0-9]{40})$/.test(manifest.sourceSha)||!manifest.files||typeof manifest.files!=='object')throw Error('Source-bound staging manifest required');
 for(const [name,hash]of Object.entries(manifest.files)){
  if(name.startsWith('/')||name.split('/').some(s=>!s||s==='.'||s==='..')||!/^[a-f0-9]{64}$/.test(hash))throw Error('Invalid staging artifact path or hash');
  const file=path.join(directory,name),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(file)!==file||digest(file)!==hash)throw Error('Staging artifact integrity failed: '+name);
 }
 const actual=[];
 function inventory(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  const file=path.join(dir,e.name);if(e.isDirectory()&&!e.isSymbolicLink())inventory(file);
  else if(e.isFile()&&!e.isSymbolicLink())actual.push(path.relative(directory,file).split(path.sep).join('/'));
  else throw Error('Staging artifact contains a link or special file');
 }}
 inventory(directory);
 if(actual.filter(n=>n!=='manifest.json').sort().join('\n')!==Object.keys(manifest.files).sort().join('\n'))throw Error('Staging artifact has untracked files');
 return manifest;
}
async function start(directory,state=path.join(os.homedir(),'.aglit-ai/staging')){
 if(process.platform!=='darwin')throw Error('Initial staging host requires its original macOS launchd session');
 directory=fs.realpathSync(directory);state=path.resolve(state);
 const s=fs.lstatSync(state);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077))throw Error('Owner-only staging state required');
 const host=privateJson(path.join(state,'host.json'));
 const uuid=require('node:child_process').execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'}).match(/"IOPlatformUUID" = "([A-F0-9-]+)"/)?.[1];
 if(host.version!==1||host.hardwareUuid!==uuid||!Number.isInteger(host.port)||host.port<1024||host.port>65535||!path.isAbsolute(host.dependencyRoot))throw Error('Original staging host identity and loopback port required');
 const artifact=manifestAt(directory),settings=privateJson(path.join(state,'environment.json'));
 if(!settings||Array.isArray(settings)||typeof settings!=='object'||Object.keys(settings).some(k=>!/^[A-Z][A-Z0-9_]*$/.test(k)||/^(CLOUDFLARE|CF)_/.test(k)))throw Error('Private staging environment required; Cloudflare credentials are not accepted');
 const required=['GOOGLE_LOGIN_CLIENT_ID','GOOGLE_LOGIN_CLIENT_SECRET','GOOGLE_LOGIN_IOS_CLIENT_ID','GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','APPLE_CLIENT_ID','STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET','STRIPE_WEB_PRO_PRICE_ID'];
 const missing=required.filter(k=>typeof settings[k]!=='string'||!settings[k].trim());
 if(missing.length)throw Error('Missing staging settings: '+missing.join(', '));
 if(!['sk_test_','rk_test_'].some(prefix=>settings.STRIPE_SECRET_KEY.startsWith(prefix))||settings.APPLE_BUNDLE_ID!=='ai.aglit.mobile.staging')throw Error('Separate staging Apple identity and Stripe sandbox key required');
 const registration=JSON.parse(fs.readFileSync(path.join(directory,'public-registration.json'),'utf8'));
 if(registration.origin!==ORIGIN||registration.googleLoginWebClientId!==settings.GOOGLE_LOGIN_CLIENT_ID||registration.googleToolsWebClientId!==settings.GOOGLE_CLIENT_ID||registration.appleClientId!==settings.APPLE_CLIENT_ID)throw Error('Staging server and built browser OAuth registrations differ');
 const keysFile=path.join(state,'keys.json');
 if(!fs.existsSync(keysFile)){
  const pair=crypto.generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{format:'der',type:'spki'},privateKeyEncoding:{format:'der',type:'pkcs8'}});
  fs.writeFileSync(keysFile,JSON.stringify({SESSION_HMAC_SECRET:crypto.randomBytes(48).toString('base64url'),AGLIT_EMAIL_LOGIN_SIGNING_KEY:crypto.randomBytes(48).toString('base64url'),AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY:pair.privateKey.toString('base64'),AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY:pair.publicKey.toString('base64')}),{flag:'wx',mode:0o600});
 }
 const keys=privateJson(keysFile);
 if(typeof keys.SESSION_HMAC_SECRET!=='string'||keys.SESSION_HMAC_SECRET.length<32||!keys.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY||!keys.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY)throw Error('Original staging keys are invalid; explicit recovery required');
 for(const k of Object.keys(keys))if(settings[k]!==undefined)throw Error('Staging identity keys must remain device-owned');
 const bindingConfig=JSON.parse(fs.readFileSync(path.join(directory,'bindings.json'),'utf8'));
 const bindings={...settings,...keys,AGLIT_DEPLOYMENT_MODE:'hosted',AGLIT_BILLING_PROVIDER:'stripe',ENVIRONMENT:'staging',AGLIT_APP_ORIGIN:ORIGIN,DOMAIN_NAME:'staging.aglit.ai',REMOTE_DEMO_DOMAIN_ROOT:'staging.aglit.ai',AGLIT_DEVICE_API_ORIGIN:'https://{deviceId}-api.staging.aglit.ai',AGLIT_DEVICE_TRANSPORT:'private',AGLIT_DATADOG_LOGS_ENABLED:'0',AGLIT_DATADOG_METRICS_ENABLED:'0'};
 const runtimeRequire=createRequire(path.join(host.dependencyRoot,'package.json'));
 const {Miniflare,coupleWebSocket}=runtimeRequire('miniflare');
 const workerOptions={modules:true,compatibilityDate:bindingConfig.compatibilityDate,compatibilityFlags:bindingConfig.compatibilityFlags};
 const notificationBindings=Object.fromEntries(['AGLIT_APP_ORIGIN','DOMAIN_NAME','REMOTE_DEMO_DOMAIN_ROOT','ENVIRONMENT','AGLIT_DEVICE_TRANSPORT','AGLIT_DEVICE_API_ORIGIN','AGLIT_DEV_TAILSCALE_ORIGINS','AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY'].filter(k=>bindings[k]!==undefined).map(k=>[k,bindings[k]]));
 const engine=new Miniflare({host:'127.0.0.1',port:0,
  kvPersist:path.join(state,'storage/kv'),r2Persist:path.join(state,'storage/r2'),durableObjectsPersist:path.join(state,'storage/do'),
  workers:[{...workerOptions,name:'aglit-staging-api',scriptPath:path.join(directory,'public-api-worker.mjs'),bindings,
   kvNamespaces:bindingConfig.kvNamespaces,r2Buckets:bindingConfig.r2Buckets,durableObjects:bindingConfig.durableObjects,
   serviceBindings:{NOTIFICATION_CAPABILITIES:'aglit-staging-notification'},
   assets:{directory:path.join(directory,'assets'),binding:'ASSETS',routerConfig:{invoke_user_worker_ahead_of_assets:true}}},
   {...workerOptions,name:'aglit-staging-notification',scriptPath:path.join(directory,'notification-capability-worker.mjs'),bindings:notificationBindings}]});
 await engine.ready;
 const notification=await engine.getWorker('aglit-staging-notification');
 const sidecar=await notification.fetch(ORIGIN+'/__staging_service_probe');
 if(sidecar.status!==404)throw Error('Staging notification capability service did not load');
 // Preserve the public origin while Miniflare listens only on loopback. No private state is exposed here.
 const server=http.createServer(async(req,res)=>{
  if(req.url==='/__aglit_staging_revision'){
   res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({version:1,origin:ORIGIN,sourceSha:artifact.sourceSha,artifactSha256:digest(path.join(directory,'manifest.json')),services:['public-api','notification-capabilities']}));return;
  }
  try{
   const url=new URL(req.url,ORIGIN);if(url.origin!==ORIGIN)throw Error('Staging request origin differs');const headers=new Headers();
   for(const[k,v]of Object.entries(req.headers))if(v!==undefined&&k!=='host')headers.set(k,Array.isArray(v)?v.join(', '):v);
   const body=['GET','HEAD'].includes(req.method)?undefined:require('node:stream').Readable.toWeb(req);
   const response=await engine.dispatchFetch(url,{method:req.method,headers,body,duplex:body?'half':undefined,redirect:'manual'});
   const responseHeaders=Object.fromEntries(response.headers);const cookies=response.headers.getSetCookie?.();if(cookies?.length)responseHeaders['set-cookie']=cookies;
   res.writeHead(response.status,responseHeaders);
   if(response.body)require('node:stream').Readable.fromWeb(response.body).pipe(res);else res.end();
  }catch{res.writeHead(502,{'cache-control':'no-store'});res.end('Staging service unavailable');}
 });
 const {WebSocketServer}=runtimeRequire('ws');
 const negotiated=new WeakMap();
 const sockets=new WebSocketServer({noServer:true,handleProtocols:(protocols,request)=>{const selected=negotiated.get(request);return selected&&protocols.has(selected)?selected:false;}});
 server.on('upgrade',async(req,socket,head)=>{
  try{
   const headers=new Headers();for(const[k,v]of Object.entries(req.headers))if(v!==undefined&&k!=='host')headers.set(k,Array.isArray(v)?v.join(', '):v);
   const url=new URL(req.url,ORIGIN);if(url.origin!==ORIGIN)throw Error('Staging upgrade origin differs');
   const response=await engine.dispatchFetch(url,{headers,redirect:'manual'});
   if(response.status!==101||!response.webSocket){socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');return;}
   const protocol=response.headers.get('sec-websocket-protocol');
   if(protocol&&!String(req.headers['sec-websocket-protocol']||'').split(',').map(value=>value.trim()).includes(protocol))throw Error('Staging WebSocket subprotocol differs');
   negotiated.set(req,protocol);
   sockets.handleUpgrade(req,socket,head,ws=>void coupleWebSocket(ws,response.webSocket).catch(()=>ws.close(1011)));
  }catch{socket.destroy();}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(host.port,'127.0.0.1',resolve);});
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{server.close();void engine.dispose().finally(()=>process.exit(0));});
 console.log('Staging compiled candidate ready: '+artifact.sourceSha+' on loopback '+host.port);
 return {server,engine};
}
module.exports={start,manifestAt,privateJson,digest,ORIGIN};
if(require.main===module)start(process.argv[2]||path.join(os.homedir(),'.aglit-ai/staging/current')).catch(error=>{console.error(error.message);process.exitCode=1;});
