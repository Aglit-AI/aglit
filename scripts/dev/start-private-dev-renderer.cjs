#!/usr/bin/env node
'use strict';
// Build the shared renderer with the normal Vite compiler, then watch source
// changes. Private remote viewers receive the same bundled UI as production.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
async function start() {
  const root = path.resolve(__dirname, '../..');
  const output = path.join(os.homedir(), '.aglit-ai/pipelines/private-dev-renderer-20261102');
  fs.mkdirSync(output, {recursive:true, mode:0o700});
  if (fs.realpathSync(output) !== output) throw Error('Canonical private renderer output required');
  Object.assign(process.env, {NODE_ENV:'production', AGLIT_VITE_MAIN_ENTRY_ONLY:'1',
    AGLIT_VITE_BUILD_OUT_DIR:path.join(output,'dist'), PUBLIC_API_URL:'https://dev.aglit.ai/api',
    AGLIT_LOCAL_PUBLIC_API_ORIGIN:'http://127.0.0.1:58887', AGLIT_PUBLIC_API_PROXY_TARGET:'local',
    AGLIT_LOCAL_DEV_BUILD:'1', SERVER_PORT:'58817', AGLIT_DEV_SERVER_PORT:'58817', REMOTE_ACCESS_SERVER_PORT:'58818',
    VITE_PUBLIC_API_BASE_URL:'https://dev.aglit.ai/api', VITE_PUBLIC_CHAT_BASE_URL:'https://dev.aglit.ai'});
  process.env.MIMALLOC_PURGE_DELAY ??= '0';
  process.env.RAYON_NUM_THREADS ??= '2';
  const {build, loadConfigFromFile, mergeConfig} = await import('vite');
  const packageRoot=path.join(root,'packages/desktop-app');
  const loaded=await loadConfigFromFile({command:'build',mode:'production'},path.join(packageRoot,'vite.config.ts'),undefined,'warn');
  if(!loaded)throw Error('Canonical renderer configuration required');
  const publishedFile=path.join(output,'published-index.html');
  const statusFile=path.join(output,'build-status.json');
  const status=(state,details={})=>{const temporary=statusFile+'.next';fs.writeFileSync(temporary,JSON.stringify({version:1,buildState:state,at:new Date().toISOString(),...details}));fs.renameSync(temporary,statusFile);};
  let revision=0,stopped=false,cycleFailed=false,bundleSucceeded=false,candidateHtml=null;
  const reloadPlugin={name:'private-renderer-source-reload',
    writeBundle(_options,bundle){
      const html=bundle['index.html'];
      if(html?.type==='asset')candidateHtml=Buffer.from(html.source);
    },
    transformIndexHtml:{order:'post',handler:()=>[{tag:'script',injectTo:'head',children:`(()=>{
      let remaining=12;const report=(kind,message,file='')=>{if(remaining--<=0)return;
        fetch('/__aglit_dev_startup_error',{method:'POST',credentials:'omit',headers:{'content-type':'application/json'},
          body:JSON.stringify({kind,message:String(message).slice(0,2400),file:String(file).split('?')[0].slice(0,500)}),keepalive:true}).catch(()=>{});};
      window.__AGLIT_REPORT_STARTUP_ERROR__=(message,stack)=>report('error',message,stack);
      report('boot','Bundled renderer started');addEventListener('error',event=>report('error',event.message||'Asset load failed',event.filename||event.target?.src||event.target?.href||''),true);
      addEventListener('unhandledrejection',event=>report('rejection',event.reason?.message||'Startup rejected'));
      for(const delay of [5000,15000,45000])setTimeout(()=>{const root=document.getElementById('root');
        report('probe',JSON.stringify({stage:window.__AGLIT_MAIN_STAGE__||'before-main',root:root?.childElementCount||0,
          loading:root?.querySelector('[role="status"]')?.textContent?.slice(0,80),classes:root?.firstElementChild?.className?.toString().slice(0,120)}));},delay);
    })();`} ]},
  };
  const config=mergeConfig(loaded.config,{configFile:false,envDir:false,root:packageRoot,base:'/remote-access/',
    plugins:[reloadPlugin],build:{outDir:path.join(output,'dist'),assetsDir:'assets/runtime-v2',rollupOptions:{output:{entryFileNames:'assets/runtime-v2/[hash].js',chunkFileNames:'assets/runtime-v2/[hash].js',assetFileNames:'assets/runtime-v2/[hash][extname]'}},emptyOutDir:false,watch:{}},
    define:{__AGLIT_HOSTED_LOCAL_APP__:'true',
      'import.meta.env.VITE_PUBLIC_API_BASE_URL':JSON.stringify('https://dev.aglit.ai/api'),
      'import.meta.env.VITE_PUBLIC_CHAT_BASE_URL':JSON.stringify('https://dev.aglit.ai')},
    preview:{host:'127.0.0.1',port:58885}});
  status('building');
  const watcher=await build(config);
  watcher.on('event',event=>{
    if(stopped)return;
    if(event.code==='START'){cycleFailed=false;bundleSucceeded=false;candidateHtml=null;status('building');return;}
    if(event.code==='ERROR'){cycleFailed=true;candidateHtml=null;status('error');console.error('[Private renderer] Build failed:',event.error?.message);return;}
    if(event.code==='BUNDLE_END'){bundleSucceeded=!cycleFailed&&candidateHtml!==null;return;}
    if(event.code!=='END')return;
    if(cycleFailed||!bundleSucceeded||candidateHtml===null){status('error');return;}
    const html=candidateHtml;
    const indexSha256=crypto.createHash('sha256').update(html).digest('hex');
    const temporary=publishedFile+'.next';fs.writeFileSync(temporary,html);fs.renameSync(temporary,publishedFile);
    status('ready',{indexSha256});revision++;
    console.log('[Private renderer] Published successful source build',revision);
  });
  const stop=async()=>{if(stopped)return;stopped=true;await watcher.close();};
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>void stop().finally(()=>process.exit(0)));
  return {stop};
}
module.exports={start};
if(require.main===module)start().catch(error=>{console.error(error.message);process.exit(1);});
