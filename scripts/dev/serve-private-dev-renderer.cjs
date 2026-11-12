#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const express=require('express');
function start(){
 const output=path.join(os.homedir(),'.aglit-ai/pipelines/private-dev-renderer-20261102');
 fs.mkdirSync(output,{recursive:true,mode:0o700});
 if(fs.realpathSync(output)!==output)throw Error('Canonical private renderer output required');
 const published=path.join(output,'published-index.html'),status=path.join(output,'build-status.json');
 const mode=process.env.AGLIT_PRIVATE_RENDERER_MODE||'hmr';
 if(!['hmr','bundled'].includes(mode))throw Error('Explicit private renderer mode required');
 const app=express();app.disable('x-powered-by');
 app.get('/remote-access/__aglit_renderer_health',async(_req,res)=>{
  if(mode==='hmr'){
   let sourceReady=false;
   try{sourceReady=(await fetch('http://127.0.0.1:58884/remote-access/index.html',{method:'HEAD',signal:AbortSignal.timeout(2500)})).ok;}catch{}
   res.status(sourceReady?200:503).set('Cache-Control','no-store').json({version:1,rendererMode:mode,sourceReady,lastGoodAvailable:fs.existsSync(published)});return;
  }
  let build={buildState:'starting'};try{build=JSON.parse(fs.readFileSync(status,'utf8'));}catch{}
  res.status(fs.existsSync(published)?200:503).set('Cache-Control','no-store').json({...build,rendererMode:mode,lastGoodAvailable:fs.existsSync(published)});
 });
 app.get('/remote-access/__aglit_renderer_changes',(_req,res)=>res.status(204).end());
 // Keep the Worker's existing authenticated shell fetch, but use Vite's source
 // document so ordinary edits use Fast Refresh instead of the bundle watcher.
 // Old hashed assets remain available for tabs opened before this switch.
 let warnedUnavailable=false;
 app.get(['/','/index.html','/remote-access/','/remote-access/index.html'],async(req,res)=>{
  if(mode==='hmr'){
  try{
   const upstream=await fetch('http://127.0.0.1:58884/remote-access/index.html',{
    // Cold source graphs take longer than the readiness probe. Leave margin
    // inside the Worker's 60-second template deadline instead of rejecting a
    // healthy cold start after 2.5 seconds.
    headers:{accept:'text/html'},signal:AbortSignal.timeout(45000),
   });
   if(!upstream.ok)throw Error('Vite document unavailable');
   const html=await upstream.text();
   if(!html.includes('/@vite/client'))throw Error('Vite source document required');
   warnedUnavailable=false;
   res.type('html').set('Cache-Control','no-store').set('X-Aglit-Renderer','vite-hmr').send(html);return;
  }catch{
   if(!warnedUnavailable){console.warn('Vite source renderer unavailable; waiting for source recovery.');warnedUnavailable=true;}
   res.status(503).set('Cache-Control','no-store').set('Retry-After','1').send('Vite source renderer is starting.');return;
  }
  }
  if(!fs.existsSync(published)){res.status(503).set('Cache-Control','no-store').send('Development renderer is building.');return;}
  res.type('html').set('Cache-Control','no-store').set('X-Aglit-Renderer','bundled');fs.createReadStream(published).on('error',()=>res.destroy()).pipe(res);
 });
 // The source document imports Vite modules, not only bundled /assets files.
 // Keep these requests on the loopback Vite server behind the existing Worker auth.
 app.use('/remote-access',async(req,res,next)=>{
  if(mode!=='hmr'||!['GET','HEAD'].includes(req.method)||
     !/^\/(?:@(?:fs|id|vite|react-refresh)(?:\/|$)|src\/|node_modules\/)/.test(req.path))return next();
  try{
   const upstream=await fetch(`http://127.0.0.1:58884/remote-access${req.url}`,{
    method:req.method,signal:AbortSignal.timeout(15000),
   });
   res.status(upstream.status).set('Cache-Control','no-store');
   const contentType=upstream.headers.get('content-type');
   if(contentType)res.set('Content-Type',contentType);
   if(req.method==='HEAD')return res.end();
   res.send(Buffer.from(await upstream.arrayBuffer()));
  }catch{
   res.status(503).set('Cache-Control','no-store').end('Vite source module unavailable');
  }
 });
 const assets=express.static(path.join(output,'dist'),{index:false,fallthrough:false,setHeaders(res,file){
  res.setHeader('Cache-Control',/[/\\][A-Za-z0-9_-]{8,}\.(?:js|css|woff2?)$/.test(file)?'public, max-age=31536000, immutable':'no-cache');
 }});
 app.use('/remote-access',assets);
 app.use((error,_req,res,_next)=>res.status(error.status||500).set('Cache-Control','no-store').end('Renderer asset unavailable'));
 const server=app.listen(58885,'127.0.0.1',()=>console.log('Private renderer file server ready on loopback port 58885'));
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>process.exit(0)));
 return server;
}
module.exports={start};if(require.main===module)start();
