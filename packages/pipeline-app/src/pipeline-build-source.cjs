'use strict';
// One mutable source/index per target/ABI. Callers retain their original target
// custody until every command has closed; an uncertain predecessor never gets
// another source directory as a fallback.
const fs=require('node:fs'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {isRehearsalBranch,openRunIds}=require('./pipeline-open-runs.cjs');
const schema=require('./pipeline-build-source.schema.json');
const digest=value=>createHash('sha256').update(value).digest('hex');
const abi=()=>`${process.platform}-${process.arch}-node${process.versions.modules}`;
const buildSourceDirectory=(cache,admittedSource)=>{
 if(admittedSource===undefined)return path.join(cache,'builds',abi(),'reusable-v1','source');
 // A controller upgrade may use another Node ABI. Existing runs retain the
 // admitted suffix; a reference never selects another cache root.
 if(typeof admittedSource!=='string'||!path.isAbsolute(admittedSource)||path.normalize(admittedSource)!==admittedSource)throw Error('Original reusable Pipeline runtime path required');
 const suffix=admittedSource.split(path.sep).slice(-4);
 if(!/^builds\/[a-z0-9]+-[a-z0-9_]+-node[1-9][0-9]*\/reusable-v1\/source$/.test(suffix.join('/')))throw Error('Original reusable Pipeline runtime path required');
 return path.join(cache,...suffix);
};
function recordedBuildSourceDirectory(run,branch,reusableBranchCache){
 const absolute=value=>typeof value==='string'&&path.isAbsolute(value)&&path.normalize(value)===value;
 if(!absolute(run?.buildDirectory))throw Error('Original Pipeline source path required');
 if(branch===undefined||branch===null||branch==='')return run.buildDirectory;
 if(typeof branch!=='string'||branch.split('/').some(part=>!part||part==='.'||part==='..'||/[\\:\u0000-\u001f]/u.test(part)))throw Error('Original Pipeline branch required');
 if(run.cacheReuse?.source?.layout==='reusable-v1'){
  if(!absolute(reusableBranchCache))throw Error('Original Pipeline branch cache required');
  return buildSourceDirectory(reusableBranchCache,run.buildDirectory);
 }
 if(!absolute(run.cacheDirectory)||!/^[a-f0-9]{40}$/.test(run.sourceCommit)||!/^[a-f0-9]{16,64}$/.test(run.configRevision))throw Error('Original legacy Pipeline source identity required');
 return path.join(run.cacheDirectory,'branches',branch,'builds',run.sourceCommit+'-'+run.configRevision.slice(0,16));
}
function recordedRunSourceDirectories(run){
 const directories=new Set([recordedBuildSourceDirectory(run)]);
 if(!Array.isArray(run.nodes))throw Error('Original Pipeline nodes required');
 for(const node of run.nodes){
  if(!node||typeof node!=='object')throw Error('Original Pipeline node required');
  const {branch}=node;
  if(branch===undefined||branch===null||branch==='')continue;
  let branchRoot;
  if(run.cacheReuse?.source?.layout==='reusable-v1'){
   if(typeof run.cacheDirectory!=='string'||!path.isAbsolute(run.cacheDirectory)||path.normalize(run.cacheDirectory)!==run.cacheDirectory||typeof branch!=='string')throw Error('Original Pipeline branch cache required');
   branchRoot=path.join(run.cacheDirectory,'branches',branch);
   if(isRehearsalBranch(run,branch)){
    if(typeof run.id!=='string'||!/^[a-z0-9_][a-z0-9_-]*$/i.test(run.id))throw Error('Original Pipeline run identity required');
    branchRoot=path.join(branchRoot,'rehearsal-runs',run.id);
   }
  }
  directories.add(recordedBuildSourceDirectory(run,branch,branchRoot));
 }
 return [...directories];
}
function readRetainedRunSources(pipelines,readRun){
 if(!pipelines||typeof pipelines!=='object'||Array.isArray(pipelines)||typeof readRun!=='function')throw Error('Original Pipeline catalog required');
 const directories=new Set();
 for(const [pipelineId,pipeline] of Object.entries(pipelines)){
  if(!pipeline||pipeline.id!==pipelineId||
    (pipeline.openRunIds!==undefined&&!Array.isArray(pipeline.openRunIds))||
    (pipeline.retainedRunIds!==undefined&&!Array.isArray(pipeline.retainedRunIds)))throw Error('Original Pipeline run index required');
  const ids=new Set([...openRunIds(pipeline),...(pipeline.retainedRunIds||[])]);
  if(pipeline.activeRunId!==undefined)ids.add(pipeline.activeRunId);
  const stageSources=new Map();
  const addStageRun=(entry,expectedSource=entry?.sourceCommit)=>{
   if(!entry||!(/^[a-f0-9]{40}$/).test(expectedSource))throw Error('Original Pipeline stage source required');
   if(stageSources.has(entry.runId)&&stageSources.get(entry.runId)!==expectedSource)throw Error('Original Pipeline stage source differs');
   stageSources.set(entry.runId,expectedSource);
   ids.add(entry.runId);
  };
  const stages=value=>{
   if(value===undefined)return [];
   if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Original Pipeline stage index required');
   return Object.values(value);
  };
  for(const list of stages(pipeline.stageCandidates)){
   if(!Array.isArray(list))throw Error('Original Pipeline candidate list required');
   for(const candidate of list){
    addStageRun(candidate);
    if(candidate.deployments!==undefined&&!Array.isArray(candidate.deployments))throw Error('Original Pipeline deployment list required');
    for(const deployment of candidate.deployments||[])addStageRun(deployment,candidate.sourceCommit);
   }
  }
  for(const deployed of stages(pipeline.stageDeployed))addStageRun(deployed);
  for(const runId of ids){
   if(typeof runId!=='string'||!/^[a-z0-9_][a-z0-9_-]*$/i.test(runId))throw Error('Original Pipeline run identity required');
   const run=readRun(pipelineId,runId);
   if(!run||run.pipelineId!==pipelineId||run.id!==runId)throw Error('Original retained Pipeline run required');
   if(stageSources.has(runId)&&stageSources.get(runId)!==run.sourceCommit)throw Error('Original Pipeline stage source differs');
   for(const directory of recordedRunSourceDirectories(run))directories.add(directory);
  }
 }
 return [...directories];
}
function record(value){
 if(!value||Object.keys(value).sort().join(',')!==schema.required.slice().sort().join(',')||
  value.kind!==schema.properties.kind.const||value.version!==1||!path.isAbsolute(value.directory)||
  !path.isAbsolute(value.repository)||!path.isAbsolute(value.commonDirectory)||
  !/^[a-f0-9]{40}$/.test(value.sourceCommit)||!/^[a-f0-9]{64}$/.test(value.inputsSha256)||
  typeof value.owner!=='string'||!value.owner||value.owner.length>256||!Number.isFinite(Date.parse(value.completedAt)))throw Error('Original reusable Pipeline source receipt required');
 return value;
}
function readBuildSourceReceipt(directory){
 const source=fs.lstatSync(directory),git=fs.lstatSync(path.join(directory,'.git'));
 const receiptPath=path.join(path.dirname(directory),'source-owner.json'),receipt=fs.lstatSync(receiptPath,{bigint:true});
 const sameReceipt=stat=>stat.isFile()&&stat.nlink===1n&&stat.dev===receipt.dev&&stat.ino===receipt.ino&&
  stat.size===receipt.size&&stat.mtimeNs===receipt.mtimeNs&&stat.ctimeNs===receipt.ctimeNs;
 const unknown=()=>Error('Existing Pipeline source has unknown custody; preserved');
 if(!source.isDirectory()||source.isSymbolicLink()||fs.realpathSync(directory)!==directory||!git.isDirectory()||git.isSymbolicLink()||
  !receipt.isFile()||receipt.isSymbolicLink()||receipt.nlink!==1n||receipt.size>65536n)throw unknown();
 const fd=fs.openSync(receiptPath,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{
  if(!sameReceipt(fs.fstatSync(fd,{bigint:true})))throw unknown();
  const data=Buffer.alloc(Number(receipt.size)+1);let length=0;
  while(length<data.length){const count=fs.readSync(fd,data,length,data.length-length,null);if(!count)break;length+=count;}
  if(length!==Number(receipt.size)||!sameReceipt(fs.fstatSync(fd,{bigint:true}))||!sameReceipt(fs.lstatSync(receiptPath,{bigint:true})))throw unknown();
  const value=record(JSON.parse(data.subarray(0,length).toString('utf8')));
  if(value.directory!==directory)throw unknown();
  return value;
 }finally{fs.closeSync(fd);}
}
async function prepareBuildSource({repository,directory,sourceCommit,sourcePaths,owner,run,mkdir,assertReusable,assertInitializationClosed}){
 if(!path.isAbsolute(repository)||!path.isAbsolute(directory)||!/^[a-f0-9]{40}$/.test(sourceCommit)||
  typeof owner!=='string'||!owner||owner.length>256||!Array.isArray(sourcePaths)||!sourcePaths.length||sourcePaths.length>4096||
  sourcePaths.some(p=>typeof p!=='string'||!p||p.includes('\\')||/[\r\n\0*?!\[\]]/.test(p)||path.posix.isAbsolute(p)||p.split('/').some(s=>s==='..'||s==='.git'||s==='node_modules'))||
  typeof run!=='function'||typeof mkdir!=='function'||typeof assertReusable!=='function')throw Error('Bound reusable Pipeline source admission required');
 const selected=[...new Set(sourcePaths)].sort(),inputsSha256=digest(JSON.stringify(selected)),parent=path.dirname(directory),receiptPath=path.join(parent,'source-owner.json');
 const git=async(args,cwd=repository,options={})=>{const result=await run('git',args,{cwd,maxBuffer:8*1024*1024,...options});return (typeof result==='string'?result:result.stdout||'').trim();};
 const longpaths=process.platform==='win32'?['-c','core.longpaths=true']:[];
 const commonDirectory=await git(['rev-parse','--path-format=absolute','--git-common-dir']);
 if(!path.isAbsolute(commonDirectory)||/[\r\n]/.test(commonDirectory))throw Error('Original repository object path required');
 const origin=await git(['remote','get-url','origin']);
 repository=fs.realpathSync(repository);
 // Validate the frozen repository profile before creating or changing source.
 // Persona repositories use apps/* manifests alongside packages/* manifests.
 let manifests=[];
 if(await git(['ls-tree','--name-only',sourceCommit,'--','scripts/dev/task-worktree-profile.json'])){
  const profile=JSON.parse(await git(['show',sourceCommit+':scripts/dev/task-worktree-profile.json']));
  if(profile.version!==1||!Array.isArray(profile.workspaceManifests)||profile.workspaceManifests.length>64||
   profile.workspaceManifests.some(p=>typeof p!=='string'||!/^(?:[a-zA-Z0-9_-]+\/)*(?:\*\/)?package\.json$/.test(p))||
   new Set(profile.workspaceManifests).size!==profile.workspaceManifests.length)throw Error('Reviewed Pipeline workspace manifest profile required');
  manifests=profile.workspaceManifests.map(p=>'/'+p);
 }
 await mkdir(parent);
 // Detect and restore files with the same line-ending policy as checkout.
 // A Windows Git default can otherwise hide a CRLF-only difference at status
 // and then reject the same file as dirty when checkout requests LF.
 const worktreeGit=[...longpaths,'-c','core.autocrlf=false','-c','core.eol=lf'];
 const exists=fs.existsSync(directory);let previous;const integrated=[];
 if(exists&&!fs.existsSync(receiptPath)){
  // Older controllers could reject the repository profile after these five
  // joined setup operations. Resume only their empty, unborn repository, using
  // the original command receipts; no checkout or build outcome is inferred.
  if(typeof assertInitializationClosed!=='function')throw Error('Existing Pipeline source has unknown custody; preserved');
  await assertInitializationClosed([
   {args:['init','--',directory],cwd:repository},
   ...[['remote','add','origin',origin],['config','remote.origin.promisor','true'],['config','remote.origin.partialclonefilter','blob:none'],['config','core.hooksPath',process.platform==='win32'?'NUL':'/dev/null']].map(args=>({args,cwd:directory})),
  ]);
  const s=fs.lstatSync(directory),g=fs.lstatSync(path.join(directory,'.git'));
  if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(directory)!==directory||!g.isDirectory()||g.isSymbolicLink()||
   JSON.stringify(fs.readdirSync(directory))!==JSON.stringify(['.git'])||
   fs.existsSync(path.join(directory,'.git/index'))||fs.existsSync(path.join(directory,'.git/logs'))||
   !/^refs\/heads\/[A-Za-z0-9._/-]+$/.test(await git(['symbolic-ref','HEAD'],directory))||
   (await git(['for-each-ref','--format=%(refname)'],directory))||
   fs.readFileSync(path.join(directory,'.git/objects/info/alternates'),'utf8')!==path.join(commonDirectory,'objects')+'\n'||
   await git(['remote','get-url','origin'],directory)!==origin||
   await git(['config','--get','remote.origin.promisor'],directory)!=='true'||
   await git(['config','--get','remote.origin.partialclonefilter'],directory)!=='blob:none'||
   await git(['config','--get','core.hooksPath'],directory)!==(process.platform==='win32'?'NUL':'/dev/null'))throw Error('Original empty Pipeline initialization changed; preserved');
  await assertReusable(null);
 }else if(exists){
  previous=readBuildSourceReceipt(directory);
  if(previous.repository!==repository||previous.commonDirectory!==commonDirectory)throw Error('Reusable Pipeline source repository changed');
  const head=await git(['rev-parse','HEAD'],directory);
  if(head!==previous.sourceCommit)throw Error('Reusable Pipeline source has authored edits; preserved');
  if(await git([...worktreeGit,'status','--porcelain','--untracked-files=no'],directory)){
   await git([...worktreeGit,'diff','--cached','--quiet'],directory);
   const names=(await git([...worktreeGit,'diff','--name-only','-z','HEAD'],directory)).split('\0').filter(Boolean);
   if(names.length>4096)throw Error('Reusable Pipeline source edit bound exceeded; preserved');
   for(const name of names){
    const file=path.join(directory,name);let stat;
    try{stat=fs.lstatSync(file,{bigint:true});}
    catch(error){if(error.code==='ENOENT')throw Error('Reusable Pipeline source has authored deletions; preserved');throw error;}
    if(!file.startsWith(directory+path.sep)||fs.realpathSync(file)!==file||!stat.isFile()||stat.nlink!==1n||typeof process.getuid==='function'&&stat.uid!==BigInt(process.getuid()))throw Error('Reusable Pipeline source has authored edits; preserved');
    const mode=stat.mode&0o111n?'100755':'100644',entries=(await git(['--literal-pathspecs','ls-tree','-z',sourceCommit,'--',name])).split('\0').filter(Boolean);
    const blob=await git([...worktreeGit,'hash-object','--',name],directory);
    // Package installs mark bin targets executable (pnpm chmods packages/cli/bin/aglit.cjs).
    // Content still equal to HEAD is not an authored edit: restore the tracked mode.
    const tracked=(await git(['--literal-pathspecs','ls-tree','-z','HEAD','--',name],directory)).split('\0').filter(Boolean);
    if(tracked.length===1&&/^100(644|755)$/.test(tracked[0].slice(0,6))&&tracked[0]===tracked[0].slice(0,6)+' blob '+blob+'\t'+name){
     fs.chmodSync(file,tracked[0].startsWith('100755')?0o755:0o644);continue;
    }
    // Restrict legacy recovery to the two generated contracts. The raw
    // bytes must be the exact CRLF expansion of the previous tracked blob.
    // Recheck their *raw* Git identity and stamp before any restoration.
    if(process.platform==='win32' && ['packages/public-api-client/src/generated-routes.ts','packages/types/schema/api.openapi.yaml'].includes(name) &&
      stat.size<16777216n && tracked.length===1 && tracked[0].startsWith('100644 blob ')){
     const data=fs.readFileSync(file);
     const lf=Buffer.from(data.toString('utf8').replaceAll('\r\n','\n'));
     const gitBlob=buf=>createHash('sha1').update('blob '+buf.length+'\0').update(buf).digest('hex');
     if(!lf.includes(13)&&lf.length<data.length&&gitBlob(data)===blob&&
       data.equals(Buffer.from(lf.toString('utf8').replaceAll('\n','\r\n')))&&
       tracked[0]==='100644 blob '+gitBlob(lf)+'\t'+name){
      integrated.push({name,blob,stamp:[stat.dev,stat.ino,stat.mode,stat.uid,stat.nlink,stat.size,stat.mtimeNs,stat.ctimeNs].map(String).join(':')});
      continue;
     }
    }
    if(entries.length!==1||entries[0]!==mode+' blob '+blob+'\t'+name)throw Error('Reusable Pipeline source has authored edits; preserved');
    integrated.push({name,blob,stamp:[stat.dev,stat.ino,stat.mode,stat.uid,stat.nlink,stat.size,stat.mtimeNs,stat.ctimeNs].map(String).join(':')});
   }
  }
  if(!integrated.length&&head===sourceCommit&&previous.inputsSha256===inputsSha256)return {reused:true,layout:'reusable-v1',sourceCommit,inputsSha256};
  // Sparse checkout can overwrite an untracked collision rather than reject it.
  // Preserve unrelated compiler output, but preflight every file/ancestor that
  // the new tree could replace before changing sparse patterns or HEAD.
  const untracked=(await git([...longpaths,'ls-files','--others','--exclude-standard','-z'],directory)).split('\0').filter(Boolean);
  if(untracked.length>4096)throw Error('Reusable Pipeline untracked file bound exceeded; preserved');
  const names=new Set(untracked),prefixes=[...new Set(untracked.flatMap(name=>name.split('/').map((_,i,a)=>a.slice(0,i+1).join('/'))))];
  const candidates=new Set(prefixes);
  for(let at=0;at<prefixes.length;at+=128){
   const entries=(await git(['--literal-pathspecs','ls-tree','-z',sourceCommit,'--',...prefixes.slice(at,at+128)])).split('\0').filter(Boolean);
   for(const entry of entries){const tab=entry.indexOf('\t'),name=entry.slice(tab+1);if(tab<0||candidates.has(name)&&(names.has(name)||!entry.startsWith('040000 ')))throw Error('Reusable Pipeline source collides with an untracked file; preserved');}
  }

  await assertReusable(previous);
 }else{
  if(fs.existsSync(receiptPath))throw Error('Reusable source receipt exists without its original directory');
  await assertReusable(null);
  await mkdir(directory);
  await git(['init','--',directory]);
  if(/[\r\n]/.test(commonDirectory))throw Error('Original repository object path required');
  const shallow=path.join(commonDirectory,'shallow');if(fs.existsSync(shallow))fs.copyFileSync(shallow,path.join(directory,'.git/shallow'),fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(path.join(directory,'.git/objects/info/alternates'),path.join(commonDirectory,'objects')+'\n',{flag:'wx',mode:0o600});
  await git(['remote','add','origin',origin],directory);
  await git(['config','remote.origin.promisor','true'],directory);
  await git(['config','remote.origin.partialclonefilter','blob:none'],directory);
  await git(['config','core.hooksPath',process.platform==='win32'?'NUL':'/dev/null'],directory);
 }
 // Preserve dependencies and compiler outputs. Only Git-owned source changes;
 // untracked collisions were checked before mutation; other untracked bytes stay.
 await assertReusable(previous||null);
 await git(['rev-parse','--verify',sourceCommit+'^{commit}']);
 // Alternates do not bulk-hydrate a partial clone. An older Git can fetch one
 // missing blob at a time during checkout, holding the controller's mutation
 // queue for minutes. Hydrate this selected tree through supervised fetches first.
 const hydrationStarted=Date.now();
 const manifestPatterns=manifests.map(p=>new RegExp('^'+p.slice(1).replaceAll('.','\\.').replaceAll('*','[^/]+')+'$'));
 const blobs=new Set();
 for(const row of (await git(['ls-tree','-r','-z',sourceCommit])).split('\0')){
  const m=/^[0-7]{6} blob ([a-f0-9]{40})\t([\s\S]+)$/.exec(row);if(!m)continue;
  const name=m[2];
  if(!name.includes('/')||selected.some(p=>p==='.'||name===p||name.startsWith(p+'/'))||manifestPatterns.some(p=>p.test(name)))blobs.add(m[1]);
 }
 // Ask only about the selected tree. Listing every local object grows with all
 // retained history, and a history rewrite pushed that list past its limit.
 // --missing=print reports absent objects without triggering a lazy fetch.
 const absent=new Set((await git(['rev-list','--objects','--missing=print',sourceCommit+'^{tree}'])).split('\n').filter(row=>row.startsWith('?')).map(row=>row.slice(1,41)));
 const missing=[...blobs].filter(oid=>absent.has(oid));
 // Keep argv bounded on Windows; each fetch requests the exact selected blobs
 // without moving a ref, writing FETCH_HEAD or starting Git maintenance.
 // Partial clones may already have the containing commit. Advertising it as
 // common history lets the server omit the very blobs this fetch needs.
 for(let offset=0;offset<missing.length;offset+=128)
  await git(['-c','maintenance.auto=false','-c','gc.auto=0','-c','fetch.negotiationAlgorithm=noop','fetch','--no-auto-maintenance','--no-write-fetch-head','--no-tags','--no-recurse-submodules','origin',...missing.slice(offset,offset+128)]);
 console.log(JSON.stringify({phase:'pipeline-source-hydration',sourceCommit,selectedBlobs:blobs.size,missingBlobs:missing.length,elapsedMs:Date.now()-hydrationStarted}));
 if(integrated.length){
  // These exact bytes already live in the selected reviewed commit. Preserve
  // staged/unknown edits; only reconcile matching generated output before Git's
  // ordinary checkout, retaining its target binding if preparation is interrupted.
  for(const row of integrated){const stat=fs.lstatSync(path.join(directory,row.name),{bigint:true});if(row.stamp!==[stat.dev,stat.ino,stat.mode,stat.uid,stat.nlink,stat.size,stat.mtimeNs,stat.ctimeNs].map(String).join(':')||await git([...worktreeGit,'hash-object','--',row.name],directory)!==row.blob)throw Error('Reusable Pipeline source changed during reconciliation; preserved');}
  fs.writeFileSync(path.join(parent,'integrated-source-'+randomUUID()+'.json'),JSON.stringify({source:previous.sourceCommit,target:sourceCommit,files:integrated.map(({name,blob})=>({name,blob}))})+'\n',{flag:'wx',mode:0o600});
  await git([...worktreeGit,'--literal-pathspecs','restore','--source=HEAD','--worktree','--',...integrated.map(row=>row.name)],directory);
 }

 // Keep the frozen Aglit workspace manifest envelope used by dependency
 // installation without allocating copies of other package source trees.
 const patterns=['/*','!/*/',...manifests,...selected.map(p=>p==='.'?'/**':'/'+p),
  '!**/node_modules/','!**/dist/','!**/dist-*/','!**/.cache/','!**/.build/',
  '!/proof/','!/.agents/proofs/','!/release-proof/','!**/coverage/','!**/.env','!**/.env.*','!**/.swift-cache/','!**/.nx/','!/test-coverage-reports/','!/agents/tmp/','!/agents/artifacts/','!/QA_OK_*/','!/packages/public-api/remote-access-dev-dist/'];
 await git(['config','core.sparseCheckout','true'],directory);
 await git(['config','core.sparseCheckoutCone','false'],directory);
 fs.mkdirSync(path.join(directory,'.git/info'),{recursive:true});
 fs.writeFileSync(path.join(directory,'.git/info/sparse-checkout'),patterns.join('\n')+'\n',{mode:0o600});
 await git([...worktreeGit,'checkout','--detach',sourceCommit],directory);
 if(await git(['rev-parse','HEAD'],directory)!==sourceCommit)throw Error('Reusable Pipeline source revision differs');
 // Git for Windows may leave long tracked paths absent despite a closed checkout.
 // Never accept an incomplete source projection as the next reusable baseline.
 if(await git([...worktreeGit,'status','--porcelain','--untracked-files=no'],directory))throw Error('Reusable Pipeline source checkout is incomplete; preserved');
 const next=record({kind:schema.properties.kind.const,version:1,directory,repository,commonDirectory,sourceCommit,inputsSha256,owner,completedAt:new Date().toISOString()});
 const temp=receiptPath+'.'+randomUUID();fs.writeFileSync(temp,JSON.stringify(next)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,receiptPath);
 return {reused:false,layout:'reusable-v1',sourceCommit,inputsSha256};
}
module.exports={abi,buildSourceDirectory,recordedBuildSourceDirectory,recordedRunSourceDirectories,readRetainedRunSources,prepareBuildSource,readBuildSourceReceipt,validateBuildSourceReceipt:record};
