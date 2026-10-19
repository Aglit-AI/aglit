#!/usr/bin/env node
'use strict';
// Loopback bridge behind Tailscale Serve. Never expose this through Funnel.
const http=require('node:http'),fs=require('node:fs');
const config=JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG,'utf8'));
const origin=new URL(config.privateOrigin);
if(origin.protocol!=='https:'||origin.hostname!=='agle.tailnet.ts.net'||origin.port)throw Error('Invalid private pipeline origin');
const token=fs.readFileSync(config.ingressCredentialPath,'utf8').trim();
if(!/^[a-f0-9]{64}$/.test(token))throw Error('Private ingress credential unavailable');
const upstream='https://pipeline.aglit.ai';
const deviceRunner=require('./pipeline-device-runner-proxy.cjs').createDeviceRunnerProxy(config);
let recovery;
const recoverySource=process.env.AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE;
if(recoverySource){
 // Installing this consumer is an explicit, reviewed original-proxy step. The
 // page never downloads, starts, or upgrades its own native execution code.
 if(!require('node:path').isAbsolute(recoverySource)||fs.realpathSync(recoverySource)!==recoverySource)throw Error('Original native recovery source unavailable');
 // The authenticated runner bridge must remain available while a listener
 // owns ordinary native work. Verify immutable installation custody now; every
 // native repair still requires the complete live/idle profile at admission.
 require(require('node:path').join(recoverySource,'scripts/deploy/pipeline-listener-update.cjs')).verifyUpdaterInstallation({config,configPath:process.env.AGLIT_PIPELINE_RUNNER_CONFIG,root:recoverySource});
}
function nativeRecovery(){
 if(!recoverySource)throw Error('Original native recovery consumer unavailable');
 if(!recovery)recovery=require(require('node:path').join(recoverySource,'scripts/deploy/pipeline-native-recovery.cjs')).createNativeRecovery({config,configPath:process.env.AGLIT_PIPELINE_RUNNER_CONFIG,root:recoverySource});
 return recovery;
}
const allowed=new Set(['/','/pipeline','/pipeline/login','/api/pipeline','/api/pipeline/commits','/api/pipeline/commands','/api/pipeline/controls','/api/pipeline/service-status','/api/pipeline/service-controls','/api/pipeline/store-review-note','/auth/email/request-code','/auth/email/verify-code']);
const server=http.createServer(async(req,res)=>{
 try{
  res.setHeader('Cache-Control','private, no-store');
  if(req.headers.host!==origin.host||!req.url?.startsWith('/')||req.url.startsWith('//')){res.writeHead(404);res.end();return;}
  const url=new URL(req.url,origin);
  if(await deviceRunner.handle(req,res))return;
  if(url.pathname==='/pipeline/login'&&req.method==='GET'){
   const nonce=require('node:crypto').randomUUID();res.setHeader('Content-Type','text/html');
   res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
   res.writeHead(200);res.end(require('./pipeline-private-login.cjs').shell(nonce));return;
  }
  if(['/auth/email/request-code','/auth/email/verify-code'].includes(url.pathname)){
   if(req.method!=='POST'||req.headers.origin!==origin.origin){res.writeHead(403);res.end();return;}
   let body=Buffer.alloc(0);for await(const chunk of req){body=Buffer.concat([body,chunk]);if(body.length>4096){res.writeHead(413);res.end();return;}}
   try{const result=await require('./pipeline-private-login.cjs').login(url.pathname,JSON.parse(body.toString()));if(result.cookies.length)res.setHeader('Set-Cookie',result.cookies);res.setHeader('Content-Type','application/json');res.writeHead(result.status);res.end(JSON.stringify(result.body));}
   catch{res.setHeader('Content-Type','application/json');res.writeHead(400);res.end('{"error":"Canonical email login unavailable or invalid input"}');}return;
  }
  // The operator API and recovery page have no TCP/Tailscale route. Only the
  // existing secret-bound child callback remains on the loopback bridge.
  if(url.pathname==='/api/pipeline/native-recovery/authorize'){
   if(!recoverySource||req.method!=='POST'||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)){res.writeHead(403);res.end();return;}
   let body=Buffer.alloc(0);for await(const chunk of req){body=Buffer.concat([body,chunk]);if(body.length>8192){res.writeHead(413);res.end();return;}}
   try{const value=await nativeRecovery().authorizeChild(JSON.parse(body.toString()),req.headers['x-aglit-native-recovery']);res.setHeader('Content-Type','application/json');res.writeHead(200);res.end(JSON.stringify(value));}catch{res.writeHead(403);res.end('{"error":"Original native repair authorization denied"}');}return;
  }
  if(!allowed.has(url.pathname)||!['GET','POST'].includes(req.method)){res.writeHead(404);res.end();return;}
  const mutating=req.method==='POST';
  if(mutating&&req.headers.origin!==origin.origin){res.writeHead(403);res.end();return;}
  if(Number(req.headers['content-length']||0)>128000){res.writeHead(413);res.end();return;}
  let body=Buffer.alloc(0);for await(const chunk of req){body=Buffer.concat([body,chunk]);if(body.length>128000){res.writeHead(413);res.end();return;}}
  // Header allowlist prevents client-supplied ingress, forwarding or identity headers.
  const headers={'x-aglit-pipeline-ingress':token};
  for(const name of ['cookie','authorization','content-type','x-aglit-csrf-token','x-csrf-token','x-aglit-csrf'])if(req.headers[name])headers[name]=req.headers[name];
  if(mutating)headers.Origin=upstream;
  const response=await fetch(upstream+url.pathname+url.search,{method:req.method,headers,body:mutating?body:undefined,redirect:'manual',signal:AbortSignal.timeout(25000)});
  for(const name of ['content-type','content-security-policy','x-content-type-options','referrer-policy'])if(response.headers.has(name))res.setHeader(name,response.headers.get(name));
  const location=response.headers.get('location');if(location){const target=new URL(location,upstream);if(target.origin!==upstream||!allowed.has(target.pathname))throw Error('Unexpected redirect');res.setHeader('Location',target.pathname+target.search);}
  const cookies=response.headers.getSetCookie();if(cookies.length)res.setHeader('Set-Cookie',cookies.map(cookie=>cookie.replace(/;\s*Domain=[^;]+/gi,'')));
  res.writeHead(response.status);res.end(Buffer.from(await response.arrayBuffer()));
 }catch{if(!res.headersSent)res.writeHead(502);res.end();}
});
server.on('upgrade',(req,socket,head)=>deviceRunner.upgrade(req,socket,head));
server.requestTimeout=30000;server.headersTimeout=10000;server.listen(18766,'127.0.0.1');
// Local operator access uses the original private state directory, never a URL
// served by Tailscale. Its existing human/session/policy checks remain mandatory.
let operatorServer;
if(recoverySource){
 const socketPath=require('node:path').join(config.stateDirectory,'native-recovery.sock');
 if(fs.existsSync(socketPath)){
  const previous=fs.lstatSync(socketPath);
  if(!previous.isSocket()||previous.uid!==process.getuid()||previous.nlink!==1||(previous.mode&0o777)!==0o600)throw Error('Original local operator socket custody changed');
  let unowned=false;
  try{require('node:child_process').execFileSync('/usr/sbin/lsof',['-nP','-t','--',socketPath],{timeout:5000,stdio:['ignore','pipe','pipe']});}
  catch(error){unowned=error.status===1&&!error.stdout?.length&&!error.stderr?.length;}
  if(!unowned)throw Error('Original local operator socket still has an owner');
  const current=fs.lstatSync(socketPath);
  if(['dev','ino','uid','mode','nlink','mtimeMs','ctimeMs'].some(key=>current[key]!==previous[key]))throw Error('Original local operator socket changed during observation');
  // Retain the exact closed inode after a reboot/crash; never unlink a live
  // endpoint or any user file to make a replacement appear available.
  fs.renameSync(socketPath,socketPath+'.retired-'+require('node:crypto').randomUUID());
 }
 operatorServer=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Type','application/json');
  if(req.url!=='/api/pipeline/native-recovery'||req.headers.host!==origin.host||!['GET','POST'].includes(req.method)){res.writeHead(404);res.end();return;}
  if(req.method==='POST'&&req.headers.origin!==origin.origin){res.writeHead(403);res.end();return;}
  try{
   let body=Buffer.alloc(0);for await(const chunk of req){body=Buffer.concat([body,chunk]);if(body.length>8192){res.writeHead(413);res.end();return;}}
   const value=await nativeRecovery().handle(req,body.length?JSON.parse(body.toString()):undefined);
   res.writeHead(200);res.end(JSON.stringify(value));
  }catch(error){const status=[401,403,503].includes(error?.nativeRecoveryStatus)?error.nativeRecoveryStatus:409;res.writeHead(status);res.end(JSON.stringify({error:'Native repair admission or outcome requires inspection; original ownership preserved'}));}
 });
 operatorServer.requestTimeout=30000;operatorServer.headersTimeout=10000;
 operatorServer.listen(socketPath,()=>fs.chmodSync(socketPath,0o600));
}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{deviceRunner.close();server.close();operatorServer?.close();});
