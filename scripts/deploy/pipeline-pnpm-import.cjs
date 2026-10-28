'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const PROTOCOL='aglit-darwin-pnpm-clone-v3';
const present=file=>{try{fs.lstatSync(file);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
function packageImportMethod(packageName,platform=process.platform){
 // CoW clones have separate writable inodes, unlike store hardlinks. Explicit
 // clone refuses pnpm's auto/clone-or-copy data-copy fallback on Mac volumes.
 return platform==='darwin'&&packageName!=='mobile-app'?'clone':packageName==='host-app'?'copy':packageName==='mobile-app'?'hardlink':undefined;
}
function directory(file){
 if(!present(file))fs.mkdirSync(file,{mode:0o700});
 const s=fs.lstatSync(file);
 if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(file)!==file||s.uid!==process.getuid()||s.mode&0o077)throw Error('Private native dependency state required');
}
function graphSharingPending(modules){
 if(typeof modules!=='string'||!path.isAbsolute(modules)||path.resolve(modules)!==modules)throw Error('Canonical native dependency graph required');
 if(!present(modules))return false;
 const graph=fs.lstatSync(modules);
 if(!graph.isDirectory()||graph.isSymbolicLink()||fs.realpathSync(modules)!==modules||graph.uid!==process.getuid()||graph.mode&0o022)throw Error('Original native dependency graph required');
 const state=path.join(modules,'.aglit-native-sharing');
 if(!present(state))return false;
 const st=fs.lstatSync(state);
 if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(state)!==state||st.uid!==process.getuid()||st.mode&0o077)throw Error('Unknown native dependency custody protected');
 return present(path.join(state,'pending.json'));
}
async function shareNativeGraph({source,modules,store,revision,jobId,run,authorize,stopped,userCas},resumeOnly=false){
 if(process.platform!=='darwin')throw Error('Native Mac dependency sharing required');
 if(userCas&&(Object.keys(userCas).sort().join(',')!=='mode,ownerSha256,root'||userCas.root!=='/Users/admin/Library/pnpm/store'||userCas.mode!=='plan'||!/^[a-f0-9]{64}$/.test(userCas.ownerSha256)||resumeOnly))throw Error('User CAS role is plan-only; apply/recovery is not admitted');
 if(![source,modules,store].every(p=>typeof p==='string'&&path.isAbsolute(p)&&fs.realpathSync(p)===p)||path.basename(modules)!=='node_modules'||!modules.startsWith(source+path.sep)||path.basename(store)!=='package-store'||path.basename(path.dirname(store))!=='shared'||!/^[a-f0-9]{40}$/.test(revision)||!/^[A-Za-z0-9._-]{1,128}$/.test(jobId))throw Error('Original native dependency identity required');
 const lock=path.join(path.dirname(store),'.package-store-lock/owner.json');
 const readOwner=()=>{
  const s=fs.lstatSync(lock);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||s.mode&0o077||s.size<1||s.size>16384)throw Error('Original store lock required');
  return fs.readFileSync(lock);
 };
 const originalOwner=readOwner();
 const check=()=>{
  if(stopped?.())throw Error('Native dependency sharing stopped');
  const bytes=readOwner();if(!bytes.equals(originalOwner))throw Error('Original shared store custody changed');
  const owner=JSON.parse(bytes);
  if(owner.pid!==process.pid||owner.jobId!==jobId)throw Error('Original store lock owner required');
 };
 check();await authorize?.();
 // Fixed metadata belongs to the existing graph, so source advancement never
 // fills a second global per-revision catalog or strands another payload pool.
 const state=path.join(modules,'.aglit-native-sharing');directory(state);
 if(fs.readdirSync(state).length>16)throw Error('Unknown native dependency state protected');
 const file=path.join(state,'invocation.json');
 if(present(file)){
  const s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||s.mode&0o077||s.size>16384)throw Error('Unknown native dependency invocation protected');
  const prior=JSON.parse(fs.readFileSync(file));
  const priorUser=prior.version===2;
  if(Object.keys(prior).sort().join(',')!==(priorUser?'jobId,modules,pid,revision,source,store,userCas,version':'jobId,modules,pid,revision,source,store,version')||![1,2].includes(prior.version)||prior.modules!==modules||prior.store!==store||prior.source!==source||!Number.isSafeInteger(prior.pid)||prior.pid<2)throw Error('Unknown native dependency invocation protected');
  if(priorUser){
   const role=prior.userCas;
   if(!role||Object.keys(role).sort().join(',')!=='mode,ownerSha256,root'||role.root!=='/Users/admin/Library/pnpm/store'||role.mode!=='plan'||!/^[a-f0-9]{64}$/.test(role.ownerSha256))throw Error('Unknown user CAS invocation protected');
   throw Error('Prior user CAS invocation protected; explicit original-owner recovery is required');
  }
  try{process.kill(prior.pid,0);throw Error('Original dependency sharing owner still active');}catch(error){if(error.code!=='ESRCH')throw error;}
 }
 const value=Buffer.from(JSON.stringify({version:userCas?2:1,pid:process.pid,jobId,source,revision,modules,store,...(userCas?{userCas}:{})}));
 const temporary=file+'.'+crypto.randomUUID()+'.tmp';
 fs.writeFileSync(temporary,value,{flag:'wx',mode:0o600});fs.renameSync(temporary,file);
 try{
  check();await authorize?.();
  // Use the owner's joined async child path: lease heartbeats and cancellation
  // remain live while native hashing/reference checks run.
  await run('/usr/bin/python3',[path.join(__dirname,'pipeline-pnpm-native-sharing.py'),file,...(resumeOnly?['--resume-only']:[])],{cwd:source,timeout:600000});
  check();await authorize?.();
 }finally{
  if(present(file)&&fs.readFileSync(file).equals(value))fs.unlinkSync(file);
 }
}
function workspaceGraphs(source,modules){
 if(modules!==path.join(source,'node_modules'))return [];
 const packages=path.join(source,'packages');if(!present(packages))return [];
 const parent=fs.lstatSync(packages);
 if(!parent.isDirectory()||parent.isSymbolicLink()||fs.realpathSync(packages)!==packages||parent.uid!==process.getuid()||parent.mode&0o022)throw Error('Original workspace package parent required');
 const names=fs.readdirSync(packages);if(names.length>128)throw Error('Bounded original workspace package inventory required');
 return names.sort().flatMap(name=>{
  const project=path.join(packages,name),entry=fs.lstatSync(project),manifest=path.join(project,'package.json');
  if(entry.isSymbolicLink())throw Error('Original workspace dependency project required');
  if(!entry.isDirectory())return [];
  const graph=path.join(project,'node_modules');if(!present(graph))return [];
  if(!/^[a-z0-9][a-z0-9._-]*$/.test(name))throw Error('Unknown workspace dependency graph protected');
  if(!entry.isDirectory()||entry.isSymbolicLink()||fs.realpathSync(project)!==project||entry.uid!==process.getuid()||entry.mode&0o022||!present(manifest))throw Error('Original workspace dependency project required');
  return [graph];
 });
}
function nativeSharingPending(modules){
 if(graphSharingPending(modules))return true;
 return workspaceGraphs(path.dirname(modules),modules).some(graphSharingPending);
}
async function shareNativeDependencies(options){
 // Resolve every known graph checkpoint before a full pass can exhaust its
 // budget. Completion still requires visiting the root and each workspace graph.
 const graphs=[options.modules,...workspaceGraphs(options.source,options.modules)];
 for(const modules of graphs)if(graphSharingPending(modules))await shareNativeGraph({...options,modules},true);
 // pnpm's hoisted layout also installs private dependencies below packages/*.
 // Preserve the one original source/store owner while admitting each exact graph.
 for(const modules of graphs)await shareNativeGraph({...options,modules});
}
async function resumeNativeDependencies(options){
 if(!graphSharingPending(options.modules))throw Error('Original pending graph custody required');
 await shareNativeGraph(options,true);
}
async function shareUserCasGraph(options){
 if(!options.userCas||options.userCas.mode!=='plan')throw Error('Explicit plan-only original user CAS role required');
 return shareNativeGraph(options);
}
module.exports={PROTOCOL,packageImportMethod,nativeSharingPending,shareNativeDependencies,resumeNativeDependencies,shareUserCasGraph};
