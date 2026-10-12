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
const allowed=new Set(['/','/pipeline','/pipeline/login','/api/pipeline','/api/pipeline/commits','/api/pipeline/commands','/api/pipeline/controls','/auth/email/request-code','/auth/email/verify-code']);
const server=http.createServer(async(req,res)=>{
 try{
  res.setHeader('Cache-Control','private, no-store');
  if(req.headers.host!==origin.host||!req.url?.startsWith('/')||req.url.startsWith('//')){res.writeHead(404);res.end();return;}
  const url=new URL(req.url,origin);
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
server.requestTimeout=30000;server.headersTimeout=10000;server.listen(18766,'127.0.0.1');
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close());
