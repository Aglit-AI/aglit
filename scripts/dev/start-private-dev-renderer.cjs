#!/usr/bin/env node
'use strict';
// Build the shared renderer with the normal Vite compiler, then watch source
// changes. Private remote viewers receive the same bundled UI as production.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
async function start() {
  const root = path.resolve(__dirname, '../..');
  const output = path.join(os.homedir(), '.aglit-ai/pipelines/private-dev-renderer-20261102');
  fs.mkdirSync(output, {recursive:true, mode:0o700});
  if (fs.realpathSync(output) !== output) throw Error('Canonical private renderer output required');
  Object.assign(process.env, {NODE_ENV:'production', AGLIT_VITE_MAIN_ENTRY_ONLY:'1',
    AGLIT_VITE_BUILD_OUT_DIR:path.join(output,'dist'), PUBLIC_API_URL:'https://console.aglit.app/api',
    AGLIT_LOCAL_PUBLIC_API_ORIGIN:'http://127.0.0.1:58887', AGLIT_PUBLIC_API_PROXY_TARGET:'local',
    AGLIT_LOCAL_DEV_BUILD:'1', SERVER_PORT:'58817', AGLIT_DEV_SERVER_PORT:'58817', REMOTE_ACCESS_SERVER_PORT:'58818',
    VITE_PUBLIC_API_BASE_URL:'https://console.aglit.app/api', VITE_PUBLIC_CHAT_BASE_URL:'https://console.aglit.app'});
  const {build, preview, loadConfigFromFile, mergeConfig} = await import('vite');
  const packageRoot=path.join(root,'packages/desktop-app');
  const loaded=await loadConfigFromFile({command:'build',mode:'production'},path.join(packageRoot,'vite.config.ts'),undefined,'warn');
  if(!loaded)throw Error('Canonical renderer configuration required');
  let revision=0,stopped=false;
  const clients=new Set();
  const reloadPlugin={name:'private-renderer-source-reload',
    transformIndexHtml:{order:'post',handler:()=>[{tag:'script',injectTo:'head',children:`(()=>{
      let revision;const changes=new EventSource('/remote-access/__aglit_renderer_changes');
      changes.onmessage=event=>{const next=Number(event.data);if(!Number.isSafeInteger(next))return;
        if(revision!==undefined&&next!==revision)location.reload();revision=next;};
      addEventListener('pagehide',()=>changes.close(),{once:true});
      let remaining=6;const report=(kind,message,file='')=>{if(remaining--<=0)return;
        fetch('/__aglit_dev_startup_error',{method:'POST',credentials:'omit',headers:{'content-type':'application/json'},
          body:JSON.stringify({kind,message:String(message).slice(0,1800),file:String(file).split('?')[0].slice(0,500)}),keepalive:true}).catch(()=>{});};
      report('boot','Bundled renderer started');addEventListener('error',event=>report('error',event.message||'Asset load failed',event.filename||event.target?.src||''),true);
      addEventListener('unhandledrejection',event=>report('rejection',event.reason?.message||'Startup rejected'));
      for(const delay of [5000,15000,45000])setTimeout(()=>{const root=document.getElementById('root');
        report('probe',JSON.stringify({stage:window.__AGLIT_MAIN_STAGE__||'before-main',root:root?.childElementCount||0,
          loading:root?.querySelector('[role="status"]')?.textContent?.slice(0,80),classes:root?.firstElementChild?.className?.toString().slice(0,120)}));},delay);
    })();`} ]},
    configurePreviewServer(server){server.middlewares.use((request,response,next)=>{
      if(new URL(request.url,'http://localhost').pathname!=='/remote-access/__aglit_renderer_changes')return next();
      if(request.method!=='GET'){response.writeHead(405).end();return;}
      response.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store','x-accel-buffering':'no'});
      response.write(`data: ${revision}\n\n`);clients.add(response);
      const timer=setInterval(()=>response.write(': keepalive\n\n'),15000);
      response.on('close',()=>{clearInterval(timer);clients.delete(response);});
    });}};
  const config=mergeConfig(loaded.config,{configFile:false,envDir:false,root:packageRoot,base:'/remote-access/',
    plugins:[reloadPlugin],build:{outDir:path.join(output,'dist'),emptyOutDir:false,watch:{}},
    define:{__AGLIT_HOSTED_LOCAL_APP__:'true',
      'import.meta.env.VITE_PUBLIC_API_BASE_URL':JSON.stringify('https://console.aglit.app/api'),
      'import.meta.env.VITE_PUBLIC_CHAT_BASE_URL':JSON.stringify('https://console.aglit.app')},
    preview:{host:'127.0.0.1',port:58885,strictPort:true,proxy:{},allowedHosts:['console.aglit.app','localhost','127.0.0.1']}});
  const watcher=await build(config);
  let server;
  const ready=new Promise((resolve,reject)=>watcher.on('event',async event=>{
    if(event.code==='ERROR'){console.error('[Private renderer] Build failed:',event.error?.message);if(!server)reject(event.error);return;}
    if(event.code!=='END'||stopped)return;
    revision++;
    if(!server){try{server=await preview({...config,plugins:[reloadPlugin]});
      console.log('Private bundled renderer ready on loopback port 58885');resolve();}catch(error){reject(error);}}
    else for(const response of clients)response.write(`data: ${revision}\n\n`);
  }));
  const stop=async()=>{if(stopped)return;stopped=true;for(const response of clients)response.end();await watcher.close();if(server)await new Promise(resolve=>server.httpServer.close(resolve));};
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>void stop().finally(()=>process.exit(0)));
  await ready;return {stop};
}
module.exports={start};
if(require.main===module)start().catch(error=>{console.error(error.message);process.exit(1);});
