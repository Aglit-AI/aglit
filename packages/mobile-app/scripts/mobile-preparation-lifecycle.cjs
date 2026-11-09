'use strict';
// Preparation inputs are disposable job state, not a permanent source per commit.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function createLifecycle(options={}) {
 const pipeline=fs.realpathSync(options.pipelineRoot||path.join(os.homedir(),'.aglit-ai/pipelines'));
 const uid=process.getuid?.();
 function owned(p,directory=false){const s=fs.lstatSync(p);if(s.isSymbolicLink()||(directory?!s.isDirectory():!s.isFile())||(uid!==undefined&&s.uid!==uid))throw Error('Original owned preparation path required');return s;}
 const state=path.join(pipeline,'cache/mobile-preparations');fs.mkdirSync(state,{recursive:true,mode:0o700});
 if(fs.realpathSync(state)!==state)throw Error('Canonical preparation catalog required');owned(state,true);
 function read(file){const s=owned(file);if(s.size>16*1024**2)throw Error('Preparation record exceeded bound');return JSON.parse(fs.readFileSync(file,'utf8'));}
 function destination(output){if(!path.isAbsolute(output)||path.resolve(output)!==output||!output.startsWith(pipeline+path.sep)||output.startsWith(state+path.sep)||fs.realpathSync(path.dirname(output))!==path.dirname(output))throw Error('Canonical generated output below Pipeline required');}
 function catalog(kind){if(!['development-ios','staging-ios','staging-android'].includes(kind))throw Error('Closed preparation kind required');const p=path.join(state,kind);fs.mkdirSync(p,{mode:0o700,recursive:true});owned(p,true);if(fs.realpathSync(p)!==p)throw Error('Aliased preparation catalog');return p;}
 function id(output){return hash(Buffer.from(output));}
 function write(file,value){const temp=file+'.'+process.pid+'.tmp';fs.writeFileSync(temp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
 function locked(kind,fn){const dir=catalog(kind),lock=path.join(dir,'.lock');fs.mkdirSync(lock,{mode:0o700});try{return fn(dir);}finally{fs.rmdirSync(lock);}}
 const generated=(parent,name)=>name==='node_modules'||['.nx','.expo','.gradle'].includes(name)||(['Pods','build','DerivedData'].includes(name)&&['ios','android'].includes(path.basename(parent)))||(name==='target'&&fs.existsSync(path.join(parent,'Cargo.toml')));
 function sourceIdentity(output){const root=path.join(output,'source');if(!fs.existsSync(root))return null;owned(root,true);const rows=[];let bytes=0;
  function visit(p){if(rows.length>50000)throw Error('Source inventory bound exceeded');const rel=path.relative(root,p),s=fs.lstatSync(p);if(uid!==undefined&&s.uid!==uid)throw Error('Foreign preparation member');if(s.isSymbolicLink()){rows.push([rel,'link',fs.readlinkSync(p)]);return;}if(s.isDirectory()){if(path.basename(p)==='.git')throw Error('Authored Git source is never disposable');for(const n of fs.readdirSync(p).sort())if(!generated(p,n))visit(path.join(p,n));return;}if(!s.isFile())throw Error('Unknown preparation source member');bytes+=s.size;if(bytes>8*1024**3)throw Error('Source hash budget exceeded');rows.push([rel,s.mode,hash(fs.readFileSync(p))]);}
  visit(root);return hash(Buffer.from(JSON.stringify(rows)));
 }
 function snapshot(output){owned(output,true);const payload=crypto.createHash('sha256');let count=0;
  function inspect(p){if(++count>200000)throw Error('Output inventory bound exceeded');const rel=path.relative(output,p),s=fs.lstatSync(p);if(s.isSymbolicLink()){payload.update(JSON.stringify([rel,'link',fs.readlinkSync(p)]));return;}if(s.isDirectory()){for(const n of fs.readdirSync(p).sort())inspect(path.join(p,n));return;}if(!s.isFile()||(uid!==undefined&&s.uid!==uid))throw Error('Unknown output member');if(!/\.log(?:[.-].*)?$/.test(p))payload.update(JSON.stringify([rel,s.dev,s.ino,s.mode,s.size,s.mtimeMs,s.ctimeMs]));}
  for(const n of fs.readdirSync(output).sort())if(n!=='source')inspect(path.join(output,n));
  return {sourceSha256:sourceIdentity(output),entries:fs.readdirSync(output).sort(),payloadIdentity:payload.digest('hex')};
 }
 function native(output){if(options.nativeInventory)return options.nativeInventory(output);
  const ps=cp.spawnSync('/bin/ps',['-ww','-axo','pid=,args='],{encoding:'utf8',timeout:15000,maxBuffer:16*1024**2});if(ps.status!==0||ps.stderr?.trim())throw Error('Native process inventory unavailable');if(ps.stdout.includes(output))return false;
  const opened=cp.spawnSync('/usr/sbin/lsof',['-nP','-Fpn'],{encoding:'utf8',timeout:60000,maxBuffer:16*1024**2});if(opened.status!==0||opened.stderr?.trim())return false;return !opened.stdout.split('\n').some(line=>line.startsWith('n')&&(line.slice(1)===output||line.slice(1).startsWith(output+path.sep)));
 }
 function pinned(output){if(options.isPinned)return options.isPinned(output);
  const repo=path.resolve(__dirname,'../../..'),controls=[path.join(pipeline,'execution.json'),path.join(os.homedir(),'.aglit-ai/package-cd/config.json')];const deploy=path.join(repo,'.deploy-state');if(fs.existsSync(deploy))for(const n of fs.readdirSync(deploy))if(n.endsWith('.json'))controls.push(path.join(deploy,n));
  const agents=path.join(os.homedir(),'Library/LaunchAgents');if(fs.existsSync(agents))for(const n of fs.readdirSync(agents))if(n.endsWith('.plist'))controls.push(path.join(agents,n));
  for(const file of controls){if(!fs.existsSync(file))continue;const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>2*1024**2)throw Error('Unknown preparation selection control');if(fs.readFileSync(file).includes(Buffer.from(output)))return true;}return false;
 }
 function records(dir,kind){return fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).map(n=>{const file=path.join(dir,n),r=read(file);if(r.kind!=='aglit-mobile-preparation-v1'||r.pool!==kind||r.id!==n.slice(0,-5)||r.id!==id(r.output))throw Error('Unknown preparation custody');destination(r.output);return {file,r};});}
 function retire(dir,kind){const all=records(dir,kind),complete=all.filter(x=>x.r.status==='complete'&&fs.existsSync(x.r.output)).sort((a,b)=>b.r.completedAt-a.r.completedAt),keep=new Set(complete.slice(0,2).map(x=>x.r.id));const result=[];
  for(const {file,r}of all){if(!fs.existsSync(r.output)||keep.has(r.id)||!['complete','preparation-failed'].includes(r.status)||!r.snapshot)continue;
   try{if(pinned(r.output)||!native(r.output))continue;const first=snapshot(r.output);if(JSON.stringify(first)!==JSON.stringify(r.snapshot))continue;if(!native(r.output)||pinned(r.output)||JSON.stringify(snapshot(r.output))!==JSON.stringify(first))continue;fs.rmSync(r.output,{recursive:true});write(file,{...r,status:'retired',retiredAt:Date.now()});result.push(r.output);}catch{/* Changed, unknown and active preparations retain custody. */}
  }return result;
 }
 function begin(output,kind){destination(output);return locked(kind,dir=>{retire(dir,kind);const rows=records(dir,kind),materialized=rows.filter(x=>fs.existsSync(x.r.output)||['preparing','prepared'].includes(x.r.status));if(materialized.length>=3)throw Error('Mobile preparation pool is full: reconcile its current/rollback/pending inputs before allocating another source');if(fs.existsSync(output))throw Error('Existing preparation must be reused or reconciled, never overwritten');const file=path.join(dir,id(output)+'.json');if(fs.existsSync(file))throw Error('An original preparation record already owns this output');const r={kind:'aglit-mobile-preparation-v1',pool:kind,id:id(output),output,status:'preparing',createdAt:Date.now(),ownerPid:process.pid};write(file,r);return {file,r};});}
 function prepared(handle,status){return locked(handle.r.pool,()=>{const r=read(handle.file);if(r.ownerPid!==process.pid||r.status!=='preparing')throw Error('Original preparation owner required');write(handle.file,{...r,status,snapshot:fs.existsSync(r.output)?snapshot(r.output):null});});}
 async function withPreparation(output,kind,fn){const handle=begin(output,kind);try{const value=await fn();prepared(handle,'prepared');return value;}catch(error){try{prepared(handle,'preparation-failed');}catch{}throw error;}}
 function complete(output){destination(output);for(const kind of ['development-ios','staging-ios','staging-android']){const dir=catalog(kind),file=path.join(dir,id(output)+'.json');if(!fs.existsSync(file))continue;return locked(kind,()=>{const r=read(file);if(r.output!==output||!['prepared','complete'].includes(r.status))throw Error('Original prepared input required');write(file,{...r,status:'complete',completedAt:Math.max(Date.now(),...records(dir,kind).map(x=>(x.r.completedAt||0)+1)),snapshot:snapshot(output)});return {retired:retire(dir,kind),boundedPool:kind};});}return {legacyOutputPreserved:true};}
 return {withPreparation,complete,begin,retire:kind=>locked(kind,dir=>retire(dir,kind))};
}
module.exports={createLifecycle};
