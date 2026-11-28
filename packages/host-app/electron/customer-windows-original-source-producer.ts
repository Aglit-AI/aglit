import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { customerHostConfiguredProfile } from '../../desktop-app/electron/customer-host-package';
import { ensureCustomerWindowsPrivateDirectory } from '../../desktop-app/electron/customer-windows-private-custody';
import { parseCustomerWindowsGuestBaseline } from '../../host-setup-shared/src/contracts/customer-windows-guest-baseline-contract';
import type { admitCustomerWindowsOriginalSourceLease } from './customer-windows-original-source-lease';
import type { CustomerWindowsSourceSnapshot } from './customer-windows-original-source-renderer';

/** Fixed source-only server. Never starts an API, package manager or arbitrary
 * command. Imported source/Vite configuration belongs to the admitted checkout. */
const bootstrap = String.raw`'use strict';
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {createRequire}=require('node:module'),{pathToFileURL}=require('node:url');
let server,root,configDependencies=[],initialized=false,stopping=false;
const send=value=>{if(process.connected)process.send(value)};
async function settleOptimizer(){
 const optimizer=server?.environments.client.depsOptimizer;if(!optimizer)return;
 await optimizer.scanProcessing;
 for(let cycle=0;cycle<8;cycle++){
  const pending=Object.values(optimizer.metadata.discovered).map(dep=>dep.processing).filter(Boolean);
  if(!pending.length)return;
  optimizer.run();await Promise.all(pending);await server.waitForRequestsIdle();
 }
 throw Error('Renderer optimizer did not settle');
}
async function stop(code){if(stopping)return;stopping=true;try{await server?.close()}finally{process.exit(code)}}
process.on('disconnect',()=>void stop(0));
process.on('uncaughtException',()=>void stop(1));process.on('unhandledRejection',()=>void stop(1));
const closed=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys;
process.on('message',message=>{void(async()=>{
 if(closed(message,'type')&&message.type==='stop'){await stop(0);return}
 if(!initialized){
  if(!closed(message,'root,type')||message.type!=='start'||typeof message.root!=='string')throw Error();
  initialized=true;root=message.root;
  const probe=net.createServer();await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve)});
  const port=probe.address().port;await new Promise((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));
  const ownRequire=createRequire(path.join(root,'packages/desktop-app/package.json'));
  const vitePackage=ownRequire.resolve('vite/package.json');
  const vite=await import(pathToFileURL(path.join(path.dirname(vitePackage),'dist/node/index.js')).href);
  const onlySource={name:'aglit-original-source-only',enforce:'pre',configureServer(instance){instance.middlewares.use((req,res,next)=>{
   const name=new URL(req.url||'/','http://127.0.0.1').pathname;
   if(!['GET','HEAD'].includes(req.method)||(/^\/api(?:\/|$)/.test(name)&&!name.startsWith('/api/src/'))||/^\/(?:remote-access|chats|agents|system|__aglit)(?:\/|$)/.test(name)){res.statusCode=404;res.end();return}next();
  })}};
  const configFile=path.join(root,'packages/desktop-app/vite.config.ts');
  const loaded=await vite.loadConfigFromFile({command:'serve',mode:'development'},configFile,path.join(root,'packages/desktop-app'),'silent');
  if(!loaded)throw Error();configDependencies=[configFile,...loaded.dependencies];
  const configured=loaded.config;
  server=await vite.createServer({...configured,configFile:false,root:path.join(root,'packages/desktop-app'),cacheDir:path.join(root,'packages/desktop-app/.cache/vite/desktop'),
   clearScreen:false,logLevel:'silent',plugins:[onlySource,...(configured.plugins||[])],server:{...configured.server,proxy:{},host:'127.0.0.1',port,strictPort:true,open:false,allowedHosts:['127.0.0.1'],
   hmr:{host:'127.0.0.1',protocol:'ws',port,clientPort:port,path:'/__vite_hmr_desktop'},fs:{...configured.server?.fs,strict:true}}});
  await server.listen();
  // Finish the ordinary entry's cold transforms/optimized inputs before the
  // first admitted graph capture. This starts no backend or guest generation.
  // Unlike warmupRequest, transformRequest propagates import failures instead
  // of announcing a ready renderer after a failed cold entry transform.
  await server.transformRequest('/src/main.tsx');await server.waitForRequestsIdle();await settleOptimizer();
  const address=server.httpServer?.address();if(!address||typeof address==='string'||address.address!=='127.0.0.1'||address.port!==port)throw Error();
  send({type:'ready',pid:process.pid,origin:'http://127.0.0.1:'+port});return;
 }
 if(!closed(message,'id,type')||message.type!=='snapshot'||!Number.isSafeInteger(message.id)||message.id<1||!server||stopping)throw Error();
 await settleOptimizer();
 const names=new Set([path.join(root,'package.json'),path.join(root,'packages/desktop-app/package.json'),
  path.join(root,'packages/desktop-app/index.html'),path.join(root,'packages/desktop-app/postcss.config.cjs'),
  path.join(root,'packages/desktop-app/tailwind.config.cjs'),...configDependencies]);
 for(const item of server.moduleGraph.idToModuleMap.values())if(item.file)names.add(item.file);
 // CSS/PostCSS content dependencies can be file-only graph entries.
 for(const file of server.moduleGraph.fileToModulesMap.keys())names.add(file);
 const files=[];for(const file of names){
  if(typeof file!=='string'||file.includes('\0'))continue;
  const relative=path.relative(root,file).split(path.sep).join('/');
  if(relative.split('/').includes('node_modules'))continue;
  if(relative.startsWith('../')||path.isAbsolute(relative)||!relative)throw Error();
  files.push(relative);
 }
 if(files.length>5000)throw Error();send({type:'snapshot',id:message.id,files:[...new Set(files)].sort()});
})().catch(()=>void stop(1))});
`;
const localDirectory = (v: unknown): v is string => typeof v === 'string' && v.length >= 4 && v.length <= 1024 &&
  /^[A-Za-z]:\\/.test(v) && !/[\x00-\x1f\x7f<>"|?*/]/.test(v) && !v.slice(2).includes(':') &&
  v.slice(3).split('\\').every(p => p && p !== '.' && p !== '..' && !/[. ]$/.test(p) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)) && path.win32.resolve(v) === v;
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const identity = (s: fs.Stats) => [s.dev,s.ino,s.size,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
class SourceEpochChanged extends Error {}
// Optimized modules are generated renderer inputs, never authored source or a
// backend closure. Admit only Vite's fixed task-local deps directory and hash
// its currently loaded bytes alongside the authored graph.
const generatedDependency = (v: string) => /^packages\/desktop-app\/\.cache\/vite\/desktop\/deps\/[A-Za-z0-9_@./-]+\.(?:js|json)$/.test(v);
const sourcePath = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 512 &&
  /^[A-Za-z0-9_@+./-]+$/.test(v) && v.split('/').every(p => p && p !== '.' && p !== '..' && !/[. ]$/.test(p) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p) &&
    !/^(?:\.git|node_modules|\.env(?:\..*)?|\.ssh|\.codex|auth\.json|credentials(?:\..*)?|user-data)$/i.test(p) &&
    (!/^\.cache$/i.test(p) || generatedDependency(v))) &&
  /\.(?:tsx?|[cm]?js|json|css|html|svg|yaml|yml|md|png|jpe?g|gif|webp|ico|woff2?|ttf)$/.test(v);

/** Renderer evidence is the currently loaded Vite module graph plus config
 * dependencies, read afresh. It is NOT the backend compiler/source-container
 * closure and cannot prove current SDK/crypto/backend parity or runtime health. */
export async function startCustomerWindowsOriginalSourceProducer(deps: {
  profile: string; sourceRoot: string; baseline: unknown;
  /** Native receiver's checkout-owner/local-volume/reparse admission, never a
   * renderer assertion. Must reject network/mapped paths before filesystem I/O. */
  assertSourceRoot(): Promise<void>;
  lease: Awaited<ReturnType<typeof admitCustomerWindowsOriginalSourceLease>>;
  node: Readonly<{path:string;bytes:number;sha256:string;baselineFingerprint:string;assertCurrent():Promise<void>}>;
}) {
  if (!localDirectory(deps.profile) || !localDirectory(deps.sourceRoot) || !localDirectory(path.win32.dirname(deps.node.path)) ||
      process.platform !== 'win32' || deps.profile !== customerHostConfiguredProfile()) throw Error('Original local source producer required');
  await deps.lease.assertLive();
  await deps.assertSourceRoot();
  const baseline = parseCustomerWindowsGuestBaseline(deps.baseline);
  const node = baseline.files.find(row => row.path === 'resources/app.asar.unpacked/dist-electron/runtime/node.exe');
  const expectedNode = path.join(deps.profile,'source-development-v1','runtime',baseline.baselineFingerprint,'node.exe');
  if (!node || deps.node.path !== expectedNode || deps.node.bytes !== node.bytes || deps.node.sha256 !== node.sha256 ||
      deps.node.baselineFingerprint !== baseline.baselineFingerprint) throw Error('Original extracted Node tuple required');
  const root = await fs.promises.lstat(deps.sourceRoot);
  if (!root.isDirectory() || root.isSymbolicLink() || (await fs.promises.realpath(deps.sourceRoot)).toLowerCase() !== deps.sourceRoot.toLowerCase())
    throw Error('Canonical source checkout required');
  await deps.lease.assertLive();
  const directory = path.join(deps.profile,'source-development-v1','runtime');
  const privateLeaf = path.join(directory,'vite-'+deps.lease.id+'-'+randomUUID());
  await ensureCustomerWindowsPrivateDirectory(directory);
  await ensureCustomerWindowsPrivateDirectory(privateLeaf,true);
  const entry = path.join(privateLeaf,'producer.cjs'), bytes = Buffer.from(bootstrap);
  await fs.promises.writeFile(entry,bytes,{flag:'wx',mode:0o400});
  const written = await fs.promises.lstat(entry);
  if (!written.isFile() || written.isSymbolicLink() || written.nlink !== 1 || hash(await fs.promises.readFile(entry)) !== hash(bytes))
    throw Error('Fixed Vite producer bootstrap required');
  const env: NodeJS.ProcessEnv = {NODE_ENV:'development',AGLIT_SOURCE_HOST_UI:'1',AGLIT_VITE_ENABLE_CHECKER:'0',ELECTRON_RUN_AS_NODE:'1',TEMP:privateLeaf,TMP:privateLeaf};
  for (const name of ['SystemRoot','windir','SystemDrive','USERPROFILE','APPDATA','LOCALAPPDATA','ProgramFiles','ProgramFiles(x86)','ProgramW6432','ComSpec','PATHEXT'])
    if (process.env[name]) env[name] = process.env[name];
  if (!env.SystemRoot || !localDirectory(env.SystemRoot)) throw Error('Native Windows source environment required');
  env.PATH = path.join(env.SystemRoot,'System32');
  env.ComSpec = path.join(env.SystemRoot,'System32','cmd.exe'); env.windir = env.SystemRoot;
  await deps.node.assertCurrent(); await deps.lease.assertLive(); await deps.assertSourceRoot(); await deps.lease.assertLive();
  const child = spawn(deps.node.path,[entry],{cwd:privateLeaf,env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  child.stdout?.resume(); child.stderr?.resume();
  let exited = false, sequence = 0, pending: Promise<CustomerWindowsSourceSnapshot> | undefined;
  let stopping: Promise<void> | undefined, expiry: ReturnType<typeof setTimeout> | undefined, heartbeat: ReturnType<typeof setInterval> | undefined;
  const closed = new Promise<void>((resolve,reject) => { child.once('error',reject); child.once('close',()=>{exited=true;resolve();}); });
  // Attach a rejection handler immediately, including while readiness is pending.
  void closed.catch(()=>{});
  const liveChild = () => { if (stopping || exited || !child.pid || child.exitCode !== null || child.signalCode !== null || !child.connected) throw Error('Owned Vite producer closed'); };
  const exchange = (request:object, matches:(v:any)=>boolean, timeoutMs=15000):Promise<any> => new Promise((resolve,reject)=>{
    const cleanup = () => { clearTimeout(timer); child.removeListener('message',message); child.removeListener('close',ended); child.removeListener('error',failed); };
    const message = (value:unknown) => { if(matches(value)){cleanup();resolve(value);} };
    const ended = () => {cleanup();reject(Error('Owned Vite producer closed'));};
    const failed = () => {cleanup();reject(Error('Owned Vite producer unavailable'));};
    const timer = setTimeout(()=>{cleanup();reject(Error('Vite producer deadline'));},timeoutMs);
    child.on('message',message);child.once('close',ended);child.once('error',failed);
    try{child.send(request,error=>{if(error)failed();});}catch{failed();}
  });
  const stopChild = () => stopping ??= (async()=>{
    clearTimeout(expiry);clearInterval(heartbeat);
    if(exited)return;
    if(child.connected)try{child.send({type:'stop'});}catch{/* Exact owned child only. */}
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{await Promise.race([closed,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('Producer stop deadline')),10000);})]);}
    catch{
      if(!exited)child.kill();let forcedTimer:ReturnType<typeof setTimeout>|undefined;
      try{await Promise.race([closed,new Promise<never>((_resolve,reject)=>{forcedTimer=setTimeout(()=>reject(Error('Owned producer closure unconfirmed')),5000);})]);}
      finally{if(forcedTimer)clearTimeout(forcedTimer);}
    }
    finally{if(timer)clearTimeout(timer);}
  })();
  let fullClosing:Promise<void>|undefined;
  const close=()=>fullClosing??=(async()=>{
    let failure:unknown;try{await stopChild();}catch(error){failure=error;}
    // The internal failure path stops only the child, avoiding a self-join.
    // External closure also joins outstanding reads and their handle cleanup.
    const capture=pending;if(capture)await capture.catch(()=>undefined);
    if(failure!==undefined)throw failure;
  })();
  try {
    const ready = await exchange({type:'start',root:deps.sourceRoot},v=>v&&Object.keys(v).sort().join(',')==='origin,pid,type'&&v.type==='ready'&&v.pid===child.pid);
    const origin = new URL(ready.origin);
    if(origin.protocol!=='http:'||origin.hostname!=='127.0.0.1'||!origin.port||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)
      throw Error('Owned loopback Vite origin required');
    await deps.node.assertCurrent(); await deps.lease.assertLive();await deps.assertSourceRoot();await deps.lease.assertLive();liveChild();
    const assertCurrent = () => pending ??= (async()=>{
      for(let attempt=0;;attempt++){
      try{
        await deps.lease.assertLive();await deps.assertSourceRoot();await deps.lease.assertLive();liveChild();const id=++sequence;
        const snapshot=await exchange({type:'snapshot',id},v=>v&&Object.keys(v).sort().join(',')==='files,id,type'&&v.type==='snapshot'&&v.id===id);
        if(!Array.isArray(snapshot.files)||snapshot.files.length<1||snapshot.files.length>5000)throw Error('Bounded renderer source graph required');
        const files=snapshot.files as unknown[];let previous='',total=0;const digest=createHash('sha256');
        for(const relative of files){
          if(!sourcePath(relative)||relative<=previous)throw Error('Closed renderer source graph required');previous=relative;
        }
        const paths=files as string[],sourceFiles:{path:string;bytes:number;sha256:string}[]=new Array(paths.length);
        const contents:Buffer[]=new Array(paths.length),heldFiles:{handle:FileHandle;file:string;stat:fs.Stats}[]=[];
        let next=0,failure:unknown;
        // Keep every existing path, byte, alias and epoch check. Only independent
        // file observations overlap; the final digest remains in sorted order.
        const read=async()=>{
          while(failure===undefined){
            const index=next++;if(index>=paths.length)return;const relative=paths[index];
            try{
              let file=deps.sourceRoot;for(const part of relative.split('/')){file=path.join(file,part);if((await fs.promises.lstat(file)).isSymbolicLink())throw Error('Source graph alias denied');}
              const before=await fs.promises.lstat(file);
              if(!before.isFile()||before.nlink!==1||before.size>16*1024**2||(total+=before.size)>128*1024**2||
                (await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())throw Error('Bounded renderer source file required');
              const handle=await fs.promises.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
              heldFiles.push({handle,file,stat:before});
              const held=await handle.stat(),content=await handle.readFile();
              if(identity(held)!==identity(before)||identity(await handle.stat())!==identity(held)||identity(await fs.promises.lstat(file))!==identity(held)||content.length!==before.size)
                throw new SourceEpochChanged('Renderer source changed during capture');
              contents[index]=content;sourceFiles[index]=Object.freeze({path:relative,bytes:content.length,sha256:hash(content)});
            }catch(error){if(failure===undefined)failure=error;}
          }
        };
        try{
          // Joining every worker also covers failure; no read/handle can outlive
          // this capture. At most eight files are being read concurrently.
          await Promise.all(Array.from({length:Math.min(8,paths.length)},read));
          if(failure!==undefined)throw failure;
          for(const held of heldFiles)if(identity(await held.handle.stat())!==identity(held.stat)||identity(await fs.promises.lstat(held.file))!==identity(held.stat))throw new SourceEpochChanged('Renderer source epoch changed');
          for(let index=0;index<paths.length;index++){digest.update(paths[index]+'\0').update(contents[index]);contents[index]=Buffer.alloc(0);}
        }finally{await Promise.all(heldFiles.map(item=>item.handle.close()));}
        await deps.lease.assertLive();await deps.assertSourceRoot();await deps.lease.assertLive();liveChild();return Object.freeze({sourceSha256:digest.digest('hex'),files:Object.freeze(sourceFiles)});
      }catch(error){
        // A concurrent source edit gets one entirely fresh capture. Native
        // authority, alias and unknown failures never enter this retry path.
        if(error instanceof SourceEpochChanged&&attempt===0)continue;
        await stopChild();throw Error('Original renderer source producer unavailable');
      }
      }
    })().finally(()=>{pending=undefined;});
    expiry=setTimeout(()=>{void close().catch(()=>{});},Math.max(1,deps.lease.expiresAt-Date.now()));
    let checking=false;
    heartbeat=setInterval(()=>{if(checking||stopping)return;checking=true;void Promise.all([deps.lease.assertLive(),deps.assertSourceRoot()]).then(()=>deps.lease.assertLive()).catch(()=>close()).finally(()=>{checking=false;}).catch(()=>{});},15000);
    expiry.unref();heartbeat.unref();
    const snapshotAfterResponse = async () => {
      // This call begins after the response body has finished. Join any older
      // observation only as a barrier, then start/join a later byte capture.
      // Its file reads therefore cannot predate this response boundary.
      const earlier = pending;
      if (earlier) await earlier;
      return assertCurrent();
    };
    return Object.freeze({origin:origin.origin,assertCurrent,snapshotAfterResponse,close});
  }catch{await close();throw Error('Original Vite source producer unavailable');}
}
