import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';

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
 const uiPort=await freePort(),apiPort=await freePort(),children:ChildProcess[]=[];
 let stopped=false;
 const close=async()=>{if(stopped)return;stopped=true;await Promise.all(children.map(child=>new Promise<void>(resolve=>{
  if(child.exitCode!==null||child.signalCode!==null){resolve();return;}child.once('close',()=>resolve());child.kill('SIGTERM');
 })));};
 const abort=()=>{void close();};options.signal.addEventListener('abort',abort,{once:true});
 const directory=path.join(options.root,'packages/host-app/.dev');fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const fd=fs.openSync(path.join(directory,'host-source-services.log'),fs.constants.O_APPEND|fs.constants.O_CREAT|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
 try{
  const tunnel=spawn('/usr/bin/ssh',['-N',...options.ssh,'-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=10','-o','ServerAliveCountMax=2',
   '-L',`127.0.0.1:${apiPort}:127.0.0.1:49117`,
   '-R',`127.0.0.1:5174:127.0.0.1:${uiPort}`,
   '-R',`127.0.0.1:${apiPort}:127.0.0.1:${apiPort}`,options.destination],{stdio:['ignore',fd,fd]});children.push(tunnel);
  let failed=false;tunnel.once('error',()=>{failed=true;});
  for(;;){
   options.signal.throwIfAborted();await options.assertLive();
   if(failed||tunnel.exitCode!==null||tunnel.signalCode!==null)throw Error('Original guest UI forwarding unavailable');
   const ready=await new Promise<boolean>(resolve=>{const socket=net.connect(apiPort,'127.0.0.1');socket.once('connect',()=>{socket.destroy();resolve(true);});socket.once('error',()=>resolve(false));});
   if(ready)break;await new Promise(resolve=>setTimeout(resolve,100));
  }
  const packageDir=path.join(options.root,'packages/desktop-app');
  const vite=path.join(path.dirname(require.resolve('vite/package.json',{paths:[packageDir]})),'bin/vite.js');
  const frontend=spawn(process.execPath,[vite,'--host','127.0.0.1','--port',String(uiPort),'--strictPort'],{cwd:packageDir,
   env:{...process.env,ELECTRON_RUN_AS_NODE:'1',NODE_ENV:'development',AGLIT_LOCAL_GUEST:'1',AGLIT_SOURCE_HOST_UI:'1',AGLIT_DEV_SERVER_PORT:String(apiPort),VITE_DESKTOP_APP_PORT:String(uiPort)},stdio:['ignore',fd,fd]});children.push(frontend);
  frontend.once('error',()=>{failed=true;});
  for(;;){
   options.signal.throwIfAborted();await options.assertLive();
   if(failed||frontend.exitCode!==null||frontend.signalCode!==null||tunnel.exitCode!==null||tunnel.signalCode!==null)throw Error('Physical-host source frontend unavailable');
   try{const response=await fetch(`http://127.0.0.1:${uiPort}/?aglitRemoteDesktopHost=1`,{signal:AbortSignal.timeout(3000),redirect:'error'});
    if(response.ok&&(await response.text()).includes('/src/main.tsx'))break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,250));
  }
  console.info(JSON.stringify({kind:'aglit-development-host-services-v1',frontend:'physical-host',api:'original-guest',uiPort,apiPort}));
  // This object is a private occurrence capability, not a caller-supplied URL.
  // A replacement child gets a different object even if the OS reuses its port.
  const sourceUi=Object.freeze({origin:`http://127.0.0.1:${uiPort}`});
  return{sourceUiOrigin:()=>!stopped&&!failed&&!options.signal.aborted&&children.every(child=>
    Number.isSafeInteger(child.pid)&&child.exitCode===null&&child.signalCode===null&&!child.killed)?sourceUi:undefined,
    close:async()=>{options.signal.removeEventListener('abort',abort);await close();}};
 }catch(error){options.signal.removeEventListener('abort',abort);await close();throw error;}
 finally{fs.closeSync(fd);}
}
