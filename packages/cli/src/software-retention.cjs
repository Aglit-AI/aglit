'use strict';
// Invoked by the existing update lifecycle, never a timer. Reuse its original
// updater lock and preserve every selected, recovery, service and native input.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const npmStagingConfig='registry=https://registry.npmjs.org/\n@aglit-ai:registry=https://registry.npmjs.org/\n';
const environments=require('./environment.cjs');
const need=(v,m)=>{if(!v)throw Error(m);};
function read(file){const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&s.nlink===1&&s.size<=1048576,'Original software control unavailable');return {raw:fs.readFileSync(file),stamp:[s.ino,s.size,s.mtimeMs,s.ctimeMs]};}
function directory(p){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&fs.realpathSync(p)===p,'Owned software directory required');return s;}
function controls(root){
 const entries=fs.readdirSync(root).filter(n=>n.endsWith('.json')&&n!=='software-retention.json').map(n=>path.join(root,n));
 const agents=path.join(require('node:os').homedir(),'Library/LaunchAgents');
 if(fs.existsSync(agents))entries.push(...fs.readdirSync(agents).filter(n=>n.endsWith('.plist')).map(n=>path.join(agents,n)));
 const held=entries.map(file=>{
  const r=read(file),raw=r.raw.toString('utf8');
  if(!file.endsWith('.json'))return {file,projection:raw};
  const selected=[];const visit=v=>{if(typeof v==='string'&&v.includes(root+path.sep))selected.push(v);else if(Array.isArray(v))v.forEach(visit);else if(v&&typeof v==='object')Object.values(v).forEach(visit);};
  const record=JSON.parse(raw);
  if(path.basename(file)==='update-recovery.json' &&
     record?.kind==='aglit-cli-activation-recovery-v1' && record.rolledBack===true){
   // A completed rollback keeps its receipt for diagnosis. Its rejected
   // candidate is no longer a recovery input. Other selectors still apply.
   const {candidate,runtime,...remaining}=record;
   visit(remaining);
  }else visit(record);
  return {file,projection:JSON.stringify([...new Set(selected)].sort())};
 });
 // Volatile health timestamps/PIDs do not change the input-path projection.
 // All controls are reread; newly added/removed paths still defer retirement.
 return {stamp:JSON.stringify(held),references:held.map(v=>v.projection).join('\n')};
}
function native(){const options={encoding:'utf8',timeout:45000,maxBuffer:64*1024*1024};const rows=[spawnSync('/bin/ps',['-axo','args='],options),spawnSync('/usr/sbin/lsof',['-nP','-Fpn'],options)];for(const r of rows)need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Complete software native inventory required');return rows.map(r=>r.stdout).join('\n');}
function software(p,lane,environment){
 directory(p);const names=fs.readdirSync(p),allowed=lane==='runtimes'?['runtime','.DS_Store']:['node_modules','package.json','package-lock.json','.DS_Store'];
 const incomplete=lane==='cli'&&/^aglit-cli-[A-Za-z0-9]{6}$/.test(path.basename(p))&&names.includes('npmrc');
 if(incomplete){
  need(read(path.join(p,'npmrc')).raw.toString('utf8')===npmStagingConfig,'Unknown npm staging config preserved');
  allowed.push('npmrc');
 }
 need(names.every(n=>allowed.includes(n)),'Unknown software-generation contents preserved');
 if(lane==='runtimes'){
  const runtime=path.join(p,'runtime'),bundleName=environment.productName+'.app';
  directory(runtime);need(fs.readdirSync(runtime).every(n=>[bundleName,'.DS_Store'].includes(n)),'Original runtime bundle required');
  const bundle=path.join(runtime,bundleName);directory(bundle);
  need(fs.existsSync(path.join(bundle,'Contents/MacOS',environment.productName)),'Original runtime executable required');
  const requirement='=anchor apple generic and identifier "'+environment.appId+'" and (certificate leaf[subject.OU] = "JXF6MR68Q8" or certificate leaf[subject.OU] = "8DVJD3J343")';
  const verified=spawnSync('/usr/bin/codesign',['--verify','--deep','--strict','--test-requirement',requirement,bundle],{encoding:'utf8',timeout:45000,maxBuffer:1048576});
  need(!verified.error&&!verified.signal&&verified.status===0,'Original signed runtime bundle required');
 }else{
  const candidates=[path.join(p,'package.json'),path.join(p,'node_modules/@aglit-ai/cli/package.json')];
  const originalPackage=candidates.some(file=>{try{return JSON.parse(read(file).raw).name==='@aglit-ai/cli';}catch{return false;}});
  const stagingManifest=incomplete&&JSON.parse(read(candidates[0]).raw);
  need(originalPackage||(stagingManifest&&Object.keys(stagingManifest).join(',')==='private'&&stagingManifest.private===true),'Original CLI package required');
 }
 const pending=[p];let count=0;
 while(pending.length){for(const e of fs.readdirSync(pending.pop(),{withFileTypes:true})){
  need(++count<=100000,'Software inventory bound reached');
  const entryPath=path.join(e.parentPath||e.path,e.name),relative=path.relative(p,entryPath);
  const packagedCode=lane==='runtimes'||relative.split(path.sep).includes('node_modules');
  need(!/^(auth\.json|credentials\.json|storage-v2\.sqlite.*|state_\d+\.sqlite.*|history\.jsonl|rollout-.*\.jsonl)$/i.test(e.name)&&
    !(e.isDirectory()&&!packagedCode&&/^(profile|agents|sessions)$/i.test(e.name)),'Embedded user state preserved');
  if(e.isDirectory())pending.push(path.join(e.parentPath||e.path,e.name));
 }}
}
function prune(root,{maxCandidates=4}={}){
 if(process.platform!=='darwin')return {disposition:'preserved',reason:'native-platform-not-qualified'};
 need(Number.isInteger(maxCandidates)&&maxCandidates>=1&&maxCandidates<=4,'Bounded software collection required');directory(root);
 const installed=JSON.parse(read(path.join(root,'installation.json')).raw);
 const environment=environments.current(installed.environment||'production');
 need(installed.kind==='aglit-computer-use-installation-v1'&&installed.root===root&&installed.profile===path.join(root,environment.profileName),'Original installed profile binding required');
 const lock=path.join(root,'updating.lock');let own=false,held,nonce;
 try{
  if(fs.existsSync(lock)){held=read(lock);const v=JSON.parse(held.raw);need(Object.keys(v).sort().join(',')==='nonce,pid'&&Number.isSafeInteger(v.pid)&&typeof v.nonce==='string'&&v.nonce.length>0,'Original updater owner required');if(v.pid!==process.pid)return {disposition:'preserved',reason:'existing-updater-owner'};nonce=v.nonce;}
  else{nonce=crypto.randomUUID();fs.writeFileSync(lock,JSON.stringify({pid:process.pid,nonce})+'\n',{flag:'wx',mode:0o600});own=true;held=read(lock);}
  const assertLock=()=>{const now=read(lock);need(now.raw.equals(held.raw)&&JSON.stringify(now.stamp)===JSON.stringify(held.stamp),'Original updater lock changed');};
  const previous=path.join(root,'software-retention.json');if(fs.existsSync(previous)){const v=JSON.parse(read(previous).raw);need(v.kind==='aglit-cli-software-retention-v1'&&v.version===1,'Original retention record required');}
  const rows=[];let inspected=0;
  // Do not spend a pass on an active generation or on unexplained contents.
  const readers=native();
  for(const lane of ['cli','runtimes']){
   const parent=path.join(root,lane);if(!fs.existsSync(parent))continue;directory(parent);
   const candidates=fs.readdirSync(parent,{withFileTypes:true}).filter(e=>e.isDirectory()&&!e.isSymbolicLink()).map(e=>path.join(parent,e.name));
   const rollback=lane==='runtimes'&&candidates.filter(p=>!installed.executable?.startsWith(p+path.sep)).sort((a,b)=>fs.lstatSync(b).mtimeMs-fs.lstatSync(a).mtimeMs)[0];
   for(const p of candidates){let disposition='preserved',reason;
    try{
     if(Date.now()-fs.lstatSync(p).mtimeMs<3600000){reason='recent-writer';continue;}
     const baseline=controls(root);if(baseline.references.includes(p)){reason='selected-or-recovery-input';continue;}
     if(p===rollback){reason='latest-previous-runtime';continue;}
     if(readers.includes(p)){reason='native-software-input';continue;}
     if(inspected>=maxCandidates){reason='inspection-budget';continue;}
     const original=directory(p);software(p,lane,environment);inspected++;
     need(!native().includes(p),'Native software input remains active');
     assertLock();need(controls(root).stamp===baseline.stamp,'Software selections changed');need(directory(p).ino===original.ino,'Software directory changed');
     need(!native().includes(p),'Software input acquired a native reader');assertLock();need(controls(root).stamp===baseline.stamp,'Software input selection changed');
     fs.rmSync(p,{recursive:true});disposition='removed';
    }catch(error){reason=String(error.message).slice(0,160);}finally{rows.push({path:p,disposition,...(reason?{reason}:{})});}
   }
  }
  const result={kind:'aglit-cli-software-retention-v1',version:1,observedAt:new Date().toISOString(),rows};
  const target=path.join(root,'software-retention.json'),temporary=target+'.'+nonce;fs.writeFileSync(temporary,JSON.stringify(result)+'\n',{flag:'wx',mode:0o600});assertLock();fs.renameSync(temporary,target);return result;
 }finally{if(own){const current=read(lock);if(JSON.parse(current.raw).nonce===nonce)fs.unlinkSync(lock);}}
}
module.exports={prune};
if(require.main===module){const args=process.argv.slice(2);if(args.length!==2||args[0]!=='--root')throw Error('Explicit original software root required');console.log(JSON.stringify(prune(args[1])));}
