import {app,BrowserWindow} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {createHash,createPublicKey,randomUUID,verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';

// Host ingests signed source into its own container. The compiler needs no
// access to another app's data, credentials, VM directory or protected profile.
export function startMacDevelopmentController():boolean {
 const selectors=process.argv.filter(value=>value.startsWith('--aglit-host-source='));
 const transports=process.argv.filter(value=>value.startsWith('--aglit-host-source-transport='));
 if(!selectors.length&&!transports.length)return false;
 if(selectors.length!==1||transports.length!==1||process.platform!=='darwin'||!(process as NodeJS.Process&{mas?:boolean}).mas||!app.isPackaged)throw Error('Signed development Host required');
 const id=selectors[0].slice('--aglit-host-source='.length),transport=/^--aglit-host-source-transport=([1-9][0-9]{0,4}):([A-Za-z0-9+/=]+)$/.exec(transports[0]);
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)||!transport||Number(transport[1])>65535)throw Error('Private Host source session required');
 const port=Number(transport[1]),der=Buffer.from(transport[2],'base64');
 if(der.length!==44||der.toString('base64')!==transport[2])throw Error('Development source signing key required');
 const key=createPublicKey({key:der,format:'der',type:'spki'});if(key.asymmetricKeyType!=='ed25519')throw Error('Development source signing key required');
 const bundle=path.resolve(process.resourcesPath,'../..');
 execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "ai.aglit.desktop.store" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists',bundle],{stdio:'pipe',timeout:30000});
 const base=path.join(app.getPath('appData'),'Aglit Host Source'),root=path.join(base,id),uid=process.getuid!();
 const names=['controller/main.cjs','controller/setup-preload.cjs','renderer/setup.js','renderer/setup.css','renderer/index.html'];
 const privateDirectory=(dir:string)=>{fs.mkdirSync(dir,{recursive:true,mode:0o700});const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o077)||fs.realpathSync(dir)!==dir)throw Error('Private Host source custody changed');};
 for(const dir of [base,root,path.join(root,'controller'),path.join(root,'renderer')])privateDirectory(dir);
 const atomic=(file:string,bytes:Buffer)=>{const temp=file+'.'+randomUUID();try{fs.writeFileSync(temp,bytes,{flag:'wx',mode:0o600});fs.renameSync(temp,file)}finally{if(fs.existsSync(temp))fs.unlinkSync(temp)}};
 const snapshot=(bytes:Buffer)=>{
  if(bytes.length>32*1024**2)throw Error('Bounded Host source required');
  const envelope=JSON.parse(bytes.toString('utf8'));
  if(!envelope||Object.keys(envelope).sort().join(',')!=='payload,signature'||typeof envelope.payload!=='string'||typeof envelope.signature!=='string')throw Error('Signed Host source required');
  const payload=Buffer.from(envelope.payload),signature=Buffer.from(envelope.signature,'base64');
  if(payload.length>24*1024**2||signature.length!==64||signature.toString('base64')!==envelope.signature||!verify(null,payload,key,signature))throw Error('Host source signature changed');
  const value=JSON.parse(envelope.payload);
  if(!value||Object.keys(value).sort().join(',')!=='files,kind,session,stop'||value.kind!=='aglit-host-source-snapshot-v1'||value.session!==id||typeof value.stop!=='boolean'||!Array.isArray(value.files)||value.files.length!==names.length)throw Error('Closed Host source compilation required');
  let total=0;
  const files=value.files.map((row:any,i:number)=>{
   if(!row||Object.keys(row).sort().join(',')!=='base64,bytes,path,sha256'||row.path!==names[i]||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>24*1024**2||typeof row.base64!=='string'||typeof row.sha256!=='string'||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error('Closed Host source file required');
   const data=Buffer.from(row.base64,'base64');total+=data.length;
   if(total>24*1024**2||data.length!==row.bytes||data.toString('base64')!==row.base64||createHash('sha256').update(data).digest('hex')!==row.sha256)throw Error('Host source compilation changed');
   return{path:row.path,bytes:row.bytes,sha256:row.sha256,data};
  });
  return{stop:value.stop as boolean,etag:'"'+createHash('sha256').update(payload).digest('hex')+'"',controller:files.slice(0,2).map((r:any)=>r.sha256).join(':'),renderer:files.slice(2).map((r:any)=>r.sha256).join(':'),files};
 };
 const install=(value:ReturnType<typeof snapshot>)=>{for(const file of value.files)atomic(path.join(root,file.path),file.data);atomic(path.join(root,'ready.json'),Buffer.from(JSON.stringify({kind:'aglit-host-source-files-v1',files:value.files.map(({path,bytes,sha256}:any)=>({path,bytes,sha256}))})));};
 // Initial synchronous admission preserves the existing before-ready identity
 // guard. No source process receives access to the Host's private container.
 let previous=snapshot(execFileSync('/usr/bin/curl',['--silent','--show-error','--fail','--max-time','10','--noproxy','*','-H','X-Aglit-Host-Source-Session: '+id,'http://127.0.0.1:'+port+'/source'],{stdio:['ignore','pipe','pipe'],timeout:12000,maxBuffer:32*1024**2}));
 if(previous.stop)throw Error('Development source session already stopped');install(previous);
 // Only this sealed, signature-checked entry can grant the controller a source
 // capability. A command-line selector or environment variable is insufficient.
 Object.defineProperty(process,Symbol.for('aglit.signed-mac-host-source-v1'),{value:Object.freeze({
  kind:'aglit-signed-mac-host-source-v1',sessionId:id,port,publicKey:transport[2],
 })});
 let closing=false,timer:NodeJS.Timeout|undefined,reported=false,restartPending=false,vetoResume:Promise<void>|undefined;
 const request=(kind:'source'|'status',body?:object):Promise<{status:number;bytes:Buffer}>=>new Promise((resolve,reject)=>{
  const data=body?Buffer.from(JSON.stringify(body)):undefined;
  const req=http.request({hostname:'127.0.0.1',port,path:'/'+kind,method:data?'POST':'GET',agent:false,headers:{'X-Aglit-Host-Source-Session':id,...(data?{'Content-Type':'application/json','Content-Length':data.length}:{'If-None-Match':previous.etag})}},res=>{
   const parts:Buffer[]=[];let bytes=0;
   res.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>(data?1024:32*1024**2))res.destroy(Error('Bounded development response required'));else parts.push(chunk)});
   res.once('error',reject);res.once('end',()=>resolve({status:res.statusCode??0,bytes:Buffer.concat(parts)}));
  });
  req.setTimeout(3000,()=>req.destroy(Error('Development launcher unavailable')));req.once('error',reject);req.end(data);
 });
 const notify=async(kind:'started'|'restart-requested'|'restart-rejected')=>{const result=await request('status',{kind,pid:process.pid});if(![200,204].includes(result.status))throw Error('Development Host status was refused');};
 const poll=async()=>{
  if(closing)return;
  try{
   const result=await request('source');
   if(result.status!==304){if(result.status!==200)throw Error('Development source unavailable');const next=snapshot(result.bytes);
    if(next.stop){previous=next;closing=true;app.quit();return;}
    install(next);
    if(next.controller!==previous.controller){await notify('restart-requested');restartPending=true;previous=next;closing=true;app.quit();return;}
    if(next.renderer!==previous.renderer)for(const window of BrowserWindow.getAllWindows()){const url=window.webContents.getURL();if(URL.canParse(url)){const parsed=new URL(url);if(parsed.hostname==='127.0.0.1'&&parsed.pathname==='/setup/local-employee')window.webContents.reloadIgnoringCache();}}
    previous=next;
   }
   reported=false;
  }catch{if(!reported)console.error('Development source unavailable; preserving the running Host');reported=true;}
  if(!closing)timer=setTimeout(()=>void poll(),reported?3000:400);
 };
 // before-quit can be vetoed by the controller while original guest work is
 // still active. Keep this sealed lifecycle handshake separate from source
 // admission, and resume only after that controller reports its cleanup veto.
 const sourceCapability=(process as any)[Symbol.for('aglit.signed-mac-host-source-v1')];
 Object.defineProperty(process,Symbol.for('aglit.signed-mac-host-source-lifecycle-v1'),{value:Object.freeze({
  capability:sourceCapability,
  resumeAfterQuitVeto:(capability:unknown)=>{
   if(capability!==sourceCapability)throw Error('Original signed development source required');
   return vetoResume??=(async()=>{
    if(previous.stop)return;
    if(restartPending){await notify('restart-rejected');restartPending=false;}
    closing=false;clearTimeout(timer);timer=setTimeout(()=>void poll(),400);
   })().finally(()=>{vetoResume=undefined});
  },
 })});
 app.on('before-quit',()=>{closing=true;clearTimeout(timer)});
 void app.whenReady().then(async()=>{try{await notify('started')}catch{console.error('Development launcher status unavailable')}if(!closing)timer=setTimeout(()=>void poll(),400)});
 require(path.join(root,'controller/main.cjs'));
 return true;
}
