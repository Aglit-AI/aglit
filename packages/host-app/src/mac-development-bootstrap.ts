import {app,BrowserWindow} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';

// Development code runs inside the actual signed Host; its native VM owner and
// enrolled profile are never replaced by an unpackaged viewer or VM adapter.
export function startMacDevelopmentController():boolean {
 const selectors=process.argv.filter(value=>value.startsWith('--aglit-host-source='));
 if(!selectors.length)return false;
 if(selectors.length!==1||process.platform!=='darwin'||!(process as NodeJS.Process&{mas?:boolean}).mas||!app.isPackaged)throw Error('Signed development Host required');
 const id=selectors[0].slice('--aglit-host-source='.length);
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))throw Error('Private Host source session required');
 const bundle=path.resolve(process.resourcesPath,'../..');
 execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "ai.aglit.desktop.store" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists',bundle],{stdio:'pipe',timeout:30000});
 const base=path.join(app.getPath('appData'),'Aglit Host Source'),root=path.join(base,id),uid=process.getuid!();
 const names=['controller/main.cjs','controller/setup-preload.cjs','renderer/setup.js','renderer/setup.css','renderer/index.html'];
 const read=(file:string,maximum:number)=>{
  for(let dir=path.dirname(file);;dir=path.dirname(dir)){
   const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o077)||fs.realpathSync(dir)!==dir)throw Error('Private Host source custody changed');
   if(dir===base)break;if(dir===path.dirname(dir))throw Error('Host source escaped its private root');
  }
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==uid||s.nlink!==1||(s.mode&0o077)||s.size<1||s.size>maximum||fs.realpathSync(file)!==file)throw Error('Private Host source file required');
   const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd),leaf=fs.lstatSync(file);
   if(['dev','ino','size','mtimeMs','ctimeMs'].some(k=>(s as any)[k]!== (after as any)[k]||(s as any)[k]!== (leaf as any)[k]))throw Error('Host source changed during admission');return bytes;
  }finally{fs.closeSync(fd)}
 };
 const admit=()=>{
  const value=JSON.parse(read(path.join(root,'ready.json'),16384).toString('utf8'));
  if(Object.keys(value).sort().join(',')!=='files,kind'||value.kind!=='aglit-host-source-files-v1'||!Array.isArray(value.files)||value.files.length!==names.length)throw Error('Closed Host source compilation required');
  for(const [i,row] of value.files.entries()){
   if(!row||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||row.path!==names[i]||!Number.isSafeInteger(row.bytes)||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error('Closed Host source file required');
   const bytes=read(path.join(root,row.path),32*1024**2);if(bytes.length!==row.bytes||createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw Error('Host source compilation changed');
  }
  return {controller:value.files.slice(0,2).map((r:any)=>r.sha256).join(':'),renderer:value.files.slice(2).map((r:any)=>r.sha256).join(':')};
 };
 let previous=admit(),closing=false,restarting=false,timer:NodeJS.Timeout|undefined;
 const marker=(name:string,value:object)=>{const file=path.join(root,name),temp=file+'.'+randomUUID();fs.writeFileSync(temp,JSON.stringify(value),{flag:'wx',mode:0o600});fs.renameSync(temp,file)};
 // Load the same production controller entry compiled from the editable source.
 require(path.join(root,'controller/main.cjs'));
 void app.whenReady().then(()=>marker('started.json',{kind:'aglit-host-source-started-v1',pid:process.pid}));
 app.once('will-quit',()=>{if(!restarting)marker('closed.json',{kind:'aglit-host-source-closed-v1'})});
 const watcher=fs.watch(root,(_event,name)=>{if(closing)return;if(name==='stop.json'){try{const stop=JSON.parse(read(path.join(root,'stop.json'),1024).toString('utf8'));if(Object.keys(stop).join(',')==='kind'&&stop.kind==='aglit-host-source-stop-v1')app.quit()}catch{}return;}if(name!=='ready.json')return;clearTimeout(timer);timer=setTimeout(()=>{
  try{const next=admit();if(next.controller!==previous.controller){closing=true;restarting=true;app.relaunch({args:process.argv.slice(1)});app.quit();return;}
   if(next.renderer!==previous.renderer)for(const window of BrowserWindow.getAllWindows()){const url=window.webContents.getURL();if(URL.canParse(url)){const parsed=new URL(url);if(parsed.hostname==='127.0.0.1'&&parsed.pathname==='/setup/local-employee')window.webContents.reloadIgnoringCache();}}
   previous=next;
  }catch{console.error('Host source rebuild unavailable; preserving the running Host');}
 },100)});
 app.once('before-quit',()=>{closing=true;clearTimeout(timer);watcher.close()});
 return true;
}
