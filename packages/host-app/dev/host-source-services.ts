import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';

const execute=promisify(execFile);
const freePort = async (): Promise<number> => {
 const server=net.createServer();await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const address=server.address();if(!address||typeof address==='string')throw Error('Private development port unavailable');
 await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return address.port;
};

/** Only the UI/build machinery runs on the physical developer Mac. These
 * private forwards retain the enrolled guest as the API/native execution owner. */
export async function startHostSourceServices(options:{root:string;ssh:readonly string[];destination:string;signal:AbortSignal;assertLive():Promise<void>}) {
 if(app.isPackaged||process.env.NODE_ENV!=='development')throw Error('Unpackaged development only');
 await options.assertLive();options.signal.throwIfAborted();
 const uiPort=await freePort(),apiPort=await freePort(),children=new Map<ChildProcess,Promise<void>>(),failed=new WeakSet<ChildProcess>(),closed=new WeakSet<ChildProcess>();
 let stopped=false,ready=false,frontend:ChildProcess|undefined,tunnel:ChildProcess|undefined,fd:number|undefined;
 let sourceUi:Readonly<{origin:string}>|undefined,retryTimer:NodeJS.Timeout|undefined,repair:Promise<void>|undefined,closing:Promise<void>|undefined,failures=0;
 const live=(child:ChildProcess|undefined):child is ChildProcess=>Boolean(child&&Number.isSafeInteger(child.pid)&&!failed.has(child)&&child.exitCode===null&&child.signalCode===null&&!child.killed);
 const assertCurrent=async()=>{if(stopped)throw Error('Development services closed');options.signal.throwIfAborted();await options.assertLive();if(stopped)throw Error('Development services closed');options.signal.throwIfAborted();};
 const own=(child:ChildProcess)=>{children.set(child,new Promise<void>(resolve=>child.once('close',()=>{closed.add(child);children.delete(child);resolve();})));child.once('error',()=>{failed.add(child);});return child;};
 const clearRetry=()=>{if(retryTimer)clearTimeout(retryTimer);retryTimer=undefined;};
 const close=()=>closing??=(async()=>{
  stopped=true;sourceUi=undefined;clearRetry();
  for(const child of children.keys())if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
  await Promise.all(children.values());await repair;
  if(fd!==undefined){fs.closeSync(fd);fd=undefined;}
 })();
 const abort=()=>{void close();};options.signal.addEventListener('abort',abort,{once:true});
 const ownsForward=async(child:ChildProcess)=>{
  await assertCurrent();if(tunnel!==child||!live(child))throw Error('Original UI forwarding changed');
  let output:string;
  try{output=(await execute('/usr/sbin/lsof',['-nP','-t','-a','-p',String(child.pid),'-iTCP@127.0.0.1:'+apiPort,'-sTCP:LISTEN'],{encoding:'utf8',timeout:3000,maxBuffer:1024})).stdout.trim();}
  catch(error){await assertCurrent();if(tunnel!==child||!live(child))throw Error('Original UI forwarding changed');if((error as {code?:unknown}).code===1)return false;throw Error('Original UI forwarding custody unavailable');}
  await assertCurrent();if(tunnel!==child||!live(child))throw Error('Original UI forwarding changed');
  if(output!==String(child.pid))throw Error('Original UI forwarding listener unavailable');return true;
 };
 const schedule=()=>{
  if(stopped||!ready||!live(frontend)||repair||retryTimer)return;
  retryTimer=setTimeout(()=>{retryTimer=undefined;if(stopped||!live(frontend))return;
   repair=(async()=>{try{
    await openTunnel();await assertCurrent();if(!live(frontend)||!live(tunnel))throw Error('Original source services changed');
    sourceUi=Object.freeze({origin:`http://127.0.0.1:${uiPort}`});failures=0;
   }catch{sourceUi=undefined;failures=Math.min(failures+1,5);}
   })().finally(()=>{repair=undefined;if(!stopped&&!sourceUi)schedule();});
  },Math.min(30000,1000*2**Math.max(1,failures)));retryTimer.unref();
 };
 const openTunnel=async()=>{
  await assertCurrent();const previous=tunnel;
  let child=previous;
  if(!live(child)){
  if(previous){
   const closure=children.get(previous);if(!closure&&!closed.has(previous))throw Error('Original UI forwarding closure unavailable');
   await closure;await assertCurrent();if(tunnel!==previous)throw Error('Original UI forwarding changed');
  }
  if(fd===undefined)throw Error('Development services closed');
  child=own(spawn('/usr/bin/ssh',['-N',...options.ssh,'-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=10','-o','ServerAliveCountMax=2',
   '-L',`127.0.0.1:${apiPort}:127.0.0.1:49117`,
   '-R',`127.0.0.1:5174:127.0.0.1:${uiPort}`,
   '-R',`127.0.0.1:${apiPort}:127.0.0.1:${apiPort}`,options.destination],{stdio:['ignore',fd,fd]}));tunnel=child;
  const spawned=child;spawned.once('close',()=>{if(tunnel!==spawned)return;sourceUi=undefined;schedule();});
  }
  if(!child)throw Error('Original UI forwarding unavailable');
  for(;;){
   await assertCurrent();if(tunnel!==child||!live(child))throw Error('Original guest UI forwarding unavailable');
   if(await ownsForward(child))return;
   await new Promise(resolve=>setTimeout(resolve,100));
  }
 };
 try{
  const directory=path.join(options.root,'packages/host-app/.dev');fs.mkdirSync(directory,{recursive:true,mode:0o700});
  fd=fs.openSync(path.join(directory,'host-source-services.log'),fs.constants.O_APPEND|fs.constants.O_CREAT|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
  await openTunnel();
  const packageDir=path.join(options.root,'packages/desktop-app');
  const vite=path.join(path.dirname(require.resolve('vite/package.json',{paths:[packageDir]})),'bin/vite.js');
  frontend=own(spawn(process.execPath,[vite,'--host','127.0.0.1','--port',String(uiPort),'--strictPort'],{cwd:packageDir,
   env:{...process.env,ELECTRON_RUN_AS_NODE:'1',NODE_ENV:'development',AGLIT_LOCAL_GUEST:'1',AGLIT_SOURCE_HOST_UI:'1',AGLIT_DEV_SERVER_PORT:String(apiPort),VITE_DESKTOP_APP_PORT:String(uiPort)},stdio:['ignore',fd,fd]}));
  frontend.once('close',()=>{sourceUi=undefined;clearRetry();});
  for(;;){
   await assertCurrent();if(!live(frontend)||!live(tunnel))throw Error('Physical-host source frontend unavailable');
   try{const response=await fetch(`http://127.0.0.1:${uiPort}/?aglitRemoteDesktopHost=1`,{signal:AbortSignal.timeout(3000),redirect:'error'});
    if(response.ok&&(await response.text()).includes('/src/main.tsx'))break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,250));
  }
  await assertCurrent();if(!live(frontend)||!live(tunnel))throw Error('Physical-host source frontend unavailable');
  console.info(JSON.stringify({kind:'aglit-development-host-services-v1',frontend:'physical-host',api:'original-guest',uiPort,apiPort}));
  // A replacement child gets a distinct private occurrence capability even
  // though Vite and its original ports remain unchanged.
  ready=true;sourceUi=Object.freeze({origin:`http://127.0.0.1:${uiPort}`});
  return{sourceUiOrigin:()=>!stopped&&!options.signal.aborted&&live(frontend)&&live(tunnel)?sourceUi:undefined,
    close:async()=>{options.signal.removeEventListener('abort',abort);await close();}};
 }catch(error){options.signal.removeEventListener('abort',abort);await close();throw error;}
}
