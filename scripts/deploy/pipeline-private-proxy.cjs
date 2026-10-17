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
let recovery;
const recoverySource=process.env.AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE;
if(recoverySource){
 // Installing this consumer is an explicit, reviewed original-proxy step. The
 // page never downloads, starts, or upgrades its own native execution code.
 if(!require('node:path').isAbsolute(recoverySource)||fs.realpathSync(recoverySource)!==recoverySource)throw Error('Original native recovery source unavailable');
 recovery=require(require('node:path').join(recoverySource,'scripts/deploy/pipeline-native-recovery.cjs')).createNativeRecovery({config,configPath:process.env.AGLIT_PIPELINE_RUNNER_CONFIG,root:recoverySource});
}
const allowed=new Set(['/','/pipeline','/pipeline/login','/api/pipeline','/api/pipeline/commits','/api/pipeline/commands','/api/pipeline/controls','/auth/email/request-code','/auth/email/verify-code']);
const server=http.createServer(async(req,res)=>{
 try{
  res.setHeader('Cache-Control','private, no-store');
  if(req.headers.host!==origin.host||!req.url?.startsWith('/')||req.url.startsWith('//')){res.writeHead(404);res.end();return;}
  const url=new URL(req.url,origin);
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
  if(['/pipeline/recovery','/api/pipeline/native-recovery','/api/pipeline/native-recovery/authorize'].includes(url.pathname)){
   if(!['GET','POST'].includes(req.method)||url.pathname==='/pipeline/recovery'&&req.method!=='GET'||url.pathname==='/api/pipeline/native-recovery/authorize'&&req.method!=='POST'||req.method==='POST'&&url.pathname!=='/api/pipeline/native-recovery/authorize'&&req.headers.origin!==origin.origin){res.writeHead(403);res.end();return;}
   let body=Buffer.alloc(0);for await(const chunk of req){body=Buffer.concat([body,chunk]);if(body.length>8192){res.writeHead(413);res.end();return;}}
   if(url.pathname==='/api/pipeline/native-recovery/authorize'){
    if(!recovery||req.method!=='POST'||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)){res.writeHead(403);res.end();return;}
    try{const value=await recovery.authorizeChild(JSON.parse(body.toString()),req.headers['x-aglit-native-recovery']);res.setHeader('Content-Type','application/json');res.writeHead(200);res.end(JSON.stringify(value));}catch{res.writeHead(403);res.end('{"error":"Original native repair authorization denied"}');}return;
   }
   try{
    if(!recovery){
     const headers={'x-aglit-pipeline-ingress':token};for(const k of ['cookie','authorization'])if(req.headers[k])headers[k]=req.headers[k];
     const authority=await fetch(upstream+'/api/pipeline',{headers,redirect:'error',signal:AbortSignal.timeout(15000)});
     if(!authority.ok){res.writeHead(authority.status===401?401:403);res.end();return;}
     res.setHeader('Content-Type','application/json');res.writeHead(503);res.end('{"version":1,"installed":false,"error":"Reviewed native Pipeline recovery consumer is not installed; no operation started"}');return;
    }
    const value=await recovery.handle(req,body.length?JSON.parse(body.toString()):undefined);
    if(url.pathname==='/pipeline/recovery'){
     if(req.method!=='GET')throw Error('Read-only Pipeline recovery page required');const nonce=require('node:crypto').randomUUID();
     res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
     res.setHeader('Content-Type','text/html');res.writeHead(200);res.end(require(require('node:path').join(recoverySource,'scripts/deploy/pipeline-native-recovery-shell.cjs')).shell(nonce));
    }else{res.setHeader('Content-Type','application/json');res.writeHead(200);res.end(JSON.stringify(value));}
   }catch(error){const status=[401,403,503].includes(error?.nativeRecoveryStatus)?error.nativeRecoveryStatus:409;const reason=['login-required','operator-denied','authority-unavailable','authority-invalid'].includes(error?.nativeRecoveryReason)?error.nativeRecoveryReason:'admission-or-outcome-unconfirmed';res.setHeader('Content-Type','application/json');res.writeHead(status);res.end(JSON.stringify({error:'Native repair admission or outcome requires inspection; original ownership preserved',reason,...(status===401?{loginUrl:'/pipeline/login'}:{})}));}return;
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
  if(url.pathname==='/pipeline'&&req.method==='GET'&&response.ok){res.writeHead(response.status);res.end((await response.text()).replace('</body>','<p><a href="/pipeline/recovery">Repair Pipeline on original Agle</a></p></body>'));}
  else{res.writeHead(response.status);res.end(Buffer.from(await response.arrayBuffer()));}
 }catch{if(!res.headersSent)res.writeHead(502);res.end();}
});
server.requestTimeout=30000;server.headersTimeout=10000;server.listen(18766,'127.0.0.1');
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close());
