#!/usr/bin/env node
'use strict';

// Physical Macs start their signed Host. An existing macOS guest starts the
// Desktop development application in that guest, preserving its original VM and employee.
const {spawn, spawnSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const root=path.resolve(__dirname,'../..');
const children=new Set();
let host,stopping=false;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const native=(exe,args)=>{const r=spawnSync(exe,args,{encoding:'utf8',timeout:5000,maxBuffer:1024*1024});if(r.status!==0)throw Error(`Cannot inspect service ownership (${exe}); existing services were preserved`);return r.stdout.trim()};
const connect=port=>new Promise(resolve=>{const socket=net.connect({host:'127.0.0.1',port});let done=false;const finish=value=>{if(done)return;done=true;socket.destroy();resolve(value)};socket.setTimeout(500);socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));socket.once('timeout',()=>finish(false))});
function listenerPids(port){
 const r=spawnSync('/usr/sbin/lsof',['-nP','-a',`-iTCP:${port}`,'-sTCP:LISTEN','-t'],{encoding:'utf8',timeout:5000});
 if(r.status!==0&&r.status!==1)throw Error('Cannot inspect listeners; preserving existing services');
 if(r.status===1&&r.stdout.trim())throw Error('Uncertain listener inventory');
 return [...new Set(r.stdout.trim().split(/\s+/).filter(Boolean).map(value=>{if(!/^\d+$/.test(value))throw Error('Invalid listener PID');return Number(value)}))];
}
function expectedAncestor(pid,service){
 for(let depth=0;pid>1&&depth<12;depth++){
  const row=native('/bin/ps',['-ww','-p',String(pid),'-o','uid=,ppid=,args=']);
  const match=/^(\d+)\s+(\d+)\s+(.+)$/.exec(row);
  if(!match||Number(match[1])!==process.getuid())return false;
  const command=match[3];
  // Compare the complete argv representation and cwd, not a substring in an
  // unrelated process. Ambiguous argv/cwd representations fail closed.
  if(command===[process.execPath,...service.args].join(' ')){
   const cwd=native('/usr/sbin/lsof',['-a','-p',String(pid),'-d','cwd','-Fn']);
   return cwd.split('\n').includes('n'+path.join(root,service.cwd));
  }
  pid=Number(match[2]);
 }
 return false;
}
async function response(port,pathname){const r=await fetch(`http://127.0.0.1:${port}${pathname}`,{redirect:'manual',signal:AbortSignal.timeout(3000)});if(r.status!==200)throw Error('Service unavailable');return r}
async function ready(service){
 try{
  if(!(await Promise.all(service.ports.map(connect))).every(Boolean))return false;
  if(service.desktopApi){
   const profile=process.env.AGLIT_USER_DATA_PATH;
   const config=JSON.parse(fs.readFileSync(path.join(profile,'ipc','sdk-ipc.json'),'utf8'));
   if(config.httpBaseUrl!=='http://127.0.0.1:55217'||typeof config.token!=='string'||!config.token)return false;
   const r=await fetch(config.httpBaseUrl+'/agents',{headers:{'x-aglit-sdk-authorization':config.token},redirect:'error',signal:AbortSignal.timeout(3000)});
   return r.status===200&&(await r.json()).success===true;
  }
  if(service.api){const a=await(await response(8787,'/health')).json(),p=await(await response(8789,'/health')).json();return a.status==='healthy'&&p.status==='ok'&&p.service==='subdomain-proxy'}
  const html=await(await response(service.ports[0],'/')).text(),client=await(await response(service.ports[0],'/@vite/client')).text();
  const title=fs.readFileSync(path.join(root,service.cwd,service.web?'app.html':'index.html'),'utf8').match(/<title>[^<]*<\/title>/)?.[0];
  return Boolean(title&&html.includes(title)&&html.includes('/src/main.tsx')&&html.includes('/@vite/client')&&client.includes('createHotContext'));
 }catch{return false}
}
async function join(child){if(child.closed)return;await new Promise(resolve=>child.once('close',resolve))}
async function stop(code){
 if(stopping)return;stopping=true;process.exitCode=code;
 // Keep local services available while Host drains guest generations and joins
 // its original VM. Never signal a borrowed service or a PID discovered by port.
 if(host&&!host.closed){host.kill('SIGTERM');const warning=setTimeout(()=>console.error('[dev] Waiting for normal Host/VM shutdown; no forced termination will be used.'),60000);await join(host);clearTimeout(warning)}
 const owned=[...children].filter(child=>child!==host&&!child.closed);
 for(const child of owned)child.kill('SIGTERM');
 await Promise.all(owned.map(join));
}
function start(service){
 const child=spawn(process.execPath,service.args,{cwd:path.join(root,service.cwd),env:process.env,stdio:'inherit'});
 children.add(child);child.closed=false;
 child.once('close',code=>{child.closed=true;children.delete(child);if(!stopping){console.error(`[dev] ${service.name} exited (${code}); joining owned services.`);void stop(code||1)}});
 child.once('error',error=>{console.error(`[dev] ${service.name}: ${error.message}`);void stop(1)});
 return child;
}
async function main(){
 if(process.platform!=='darwin')throw Error('Mac native shared stack required');
 const guest=require('./mac-development-environment.cjs').isMacVirtualMachine();
 if(process.env.AGLIT_DEV_WITH_MOBILE==='1')throw Error('Mobile composition requires the existing interactive tmux entry; this supervisor owns only the native Mac shared stack');
 const envPath=path.join(root,'.env.development');
 const loaded=fs.existsSync(envPath)?require('dotenv').parse(fs.readFileSync(envPath)):{};
 for(const [key,value]of Object.entries(loaded))if(process.env[key]===undefined)process.env[key]=value;
 if(guest){
  require('../../packages/desktop-app/scripts/dev-user-data.js').applyDevUserDataIsolation(process.env,{force:true});
  process.env.SERVER_HOST='127.0.0.1';
  process.env.AGLIT_API_MODE='hmr';
  process.env.AGLIT_API_SDK_USE_XPC='0';
  process.env.AGLIT_SDK_XPC_ONLY='0';
  process.env.VITE_DESKTOP_RUNTIME_URL='http://127.0.0.1:55217';
  process.env.AGLIT_DEV_CREATE_LOCAL_WINDOW='1';
 }
 for(const [key,value]of Object.entries({AGLIT_LOCAL_APP_HOSTNAME:'localhost',AGLIT_LOCAL_APP_PUBLIC_ORIGIN:'http://localhost:8788'})){
  if(process.env[key]&&process.env[key]!==value)throw Error(`Native source development requires ${key}=${value}`);process.env[key]=value;
 }
 // Vite exposes only VITE_* values to the browser. Keep the source login and
 // session handoff on this stack even when an older checkout configured a domain.
 Object.assign(process.env,{VITE_LOCAL_APP_HOSTNAME:'localhost',VITE_PUBLIC_CHAT_BASE_URL:'http://localhost:8788',VITE_PUBLIC_API_BASE_URL:'/api'});
 for(const [name,value]of Object.entries({VITE_DESKTOP_APP_PORT:'5174',AGLIT_LOCAL_DESKTOP_VITE_PORT:'5174',AGLIT_LOCAL_APP_VITE_PORT:'6173',AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT:'8788',AGLIT_LOCAL_PUBLIC_API_PORT:'8787',AGLIT_LOCAL_SUBDOMAIN_UPSTREAM_PORT:'8789',AGLIT_LOCAL_PUBLIC_API_INSPECTOR_PORT:'9229',AGLIT_LOCAL_SUBDOMAIN_INSPECTOR_PORT:'9230'})){
  if(process.env[name]&&process.env[name]!==value)throw Error(`Shared native stack requires ${name}=${value}`);process.env[name]=value;
 }
 Object.assign(process.env,{NODE_ENV:'development',AGLIT_SOURCE_HOST_UI:guest?'0':'1',AGLIT_SKIP_LEAN_VM:'1',AGLIT_SKIP_GCP_SETUP:'1',AGLIT_SKIP_GCP_CHECK:'1',NX_DAEMON:'false'});
 if(process.env.AGLIT_DEV_WITH_PUBLIC_API!=='0'){
  process.env.AGLIT_PUBLIC_API_URL||='http://127.0.0.1:8787';
  process.env.AGLIT_DEV_PUBLIC_API_BASE_URL||=process.env.AGLIT_PUBLIC_API_URL;
 }
 const vite=path.join(path.dirname(require.resolve('vite/package.json')),'bin/vite.js');
 const services=[
  {name:'Public API and HTTPS proxy',api:true,ports:[8787,8788,8789],reserved:[9229,9230],cwd:'packages/public-api',args:[path.join(root,'packages/public-api/infra/scripts/dev-local.js'),'--local'],enabled:process.env.AGLIT_DEV_WITH_PUBLIC_API!=='0'},
  {name:'Shared renderer',ports:[5174],cwd:'packages/desktop-app',args:[vite,'--host','127.0.0.1','--port','5174','--strictPort'],enabled:process.env.AGLIT_DEV_WITH_ELECTRON!=='0'},
  {name:'Console',web:true,ports:[6173],cwd:'packages/web-app',args:[vite,'--config','vite.config.app.ts','--host','127.0.0.1','--port','6173','--strictPort'],enabled:process.env.AGLIT_DEV_WITH_WEB!=='0'},
  {name:'Desktop source application',desktopApi:true,ports:[55217],reserved:[55218,55219,55220,55221,55280],cwd:'packages/desktop-app',args:[path.join(root,'packages/desktop-app/scripts/run-dev-electron.js')],enabled:guest&&process.env.AGLIT_DEV_WITH_ELECTRON!=='0'},
 ].filter(service=>service.enabled);
 // Complete ownership preflight before starting any service. A partial/unknown
 // stack is preserved and must be repaired by its owner, never killed here.
 for(const service of services){
  const occupied=[...service.ports,...(service.reserved||[])].flatMap(port=>listenerPids(port));
  if(!occupied.length)continue;
  if(!occupied.every(pid=>expectedAncestor(pid,service))||!await ready(service))throw Error(`${service.name} has an unknown owner or is not ready; existing listeners were preserved`);
  service.reuse=true;
 }
 for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,()=>void stop(signal==='SIGINT'?130:143));
 for(const service of services){
  if(stopping)return;
  if(service.reuse){console.info(`[dev] Reusing ${service.name}; its owner retains shutdown responsibility.`);continue}
  console.info(`[dev] Starting ${service.name}.`);const child=start(service);if(service.desktopApi)host=child;
  const deadline=Date.now()+120000;
  while(!await ready(service)){if(stopping)return;if(Date.now()>deadline)throw Error(`${service.name} readiness timed out`);await delay(500)}
 }
 if(stopping)return;
 if(!guest&&process.env.AGLIT_DEV_WITH_ELECTRON!=='0')host=start({name:'Native Aglit Host',cwd:'.',args:[path.join(root,'packages/desktop-app/controller-dev/start-mac-host.cjs')]});
 console.info(guest
  ?'[dev] Desktop development application and renderer HMR are ready in this existing VM; console: http://localhost:8788/. Employee data stays in its original profile; native product actions retain their existing admission.'
  :'[dev] Local services are ready at http://localhost:8788/; native Host source admission and guest readiness are reported by Host.');
}
if(require.main===module)main().catch(error=>{console.error(`[dev] ${error.message}`);void stop(1)});
