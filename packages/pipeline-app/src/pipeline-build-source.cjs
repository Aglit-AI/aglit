'use strict';
// One mutable source/index per target/ABI. Callers retain their original target
// custody until every command has closed; an uncertain predecessor never gets
// another source directory as a fallback.
const fs=require('node:fs'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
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
function record(value){
 if(!value||Object.keys(value).sort().join(',')!==schema.required.slice().sort().join(',')||
  value.kind!==schema.properties.kind.const||value.version!==1||!path.isAbsolute(value.directory)||
  !path.isAbsolute(value.repository)||!path.isAbsolute(value.commonDirectory)||
  !/^[a-f0-9]{40}$/.test(value.sourceCommit)||!/^[a-f0-9]{64}$/.test(value.inputsSha256)||
  typeof value.owner!=='string'||!value.owner||value.owner.length>256||!Number.isFinite(Date.parse(value.completedAt)))throw Error('Original reusable Pipeline source receipt required');
 return value;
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
  const s=fs.lstatSync(directory),g=fs.lstatSync(path.join(directory,'.git')),r=fs.lstatSync(receiptPath);
  if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(directory)!==directory||!g.isDirectory()||g.isSymbolicLink()||!r.isFile()||r.isSymbolicLink()||r.nlink!==1||r.size>65536)throw Error('Existing Pipeline source has unknown custody; preserved');
  previous=record(JSON.parse(fs.readFileSync(receiptPath,'utf8')));
  if(previous.directory!==directory||previous.repository!==repository||previous.commonDirectory!==commonDirectory)throw Error('Reusable Pipeline source repository changed');
  const head=await git(['rev-parse','HEAD'],directory);
  if(head!==previous.sourceCommit)throw Error('Reusable Pipeline source has authored edits; preserved');
  if(await git([...longpaths,'status','--porcelain','--untracked-files=no'],directory)){
   await git([...longpaths,'diff','--cached','--quiet'],directory);
   const names=(await git([...longpaths,'diff','--name-only','-z','HEAD'],directory)).split('\0').filter(Boolean);
   if(names.length>4096)throw Error('Reusable Pipeline source edit bound exceeded; preserved');
   for(const name of names){
    const file=path.join(directory,name);let stat;
    try{stat=fs.lstatSync(file,{bigint:true});}
    catch(error){if(error.code==='ENOENT')throw Error('Reusable Pipeline source has authored deletions; preserved');throw error;}
    if(!file.startsWith(directory+path.sep)||fs.realpathSync(file)!==file||!stat.isFile()||stat.nlink!==1n||typeof process.getuid==='function'&&stat.uid!==BigInt(process.getuid()))throw Error('Reusable Pipeline source has authored edits; preserved');
    const mode=stat.mode&0o111n?'100755':'100644',entries=(await git(['--literal-pathspecs','ls-tree','-z',sourceCommit,'--',name])).split('\0').filter(Boolean);
    const blob=await git([...longpaths,'hash-object','--',name],directory);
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
 // This enumerates local objects without triggering a lazy fetch on older Git.
 const available=new Set((await git(['cat-file','--batch-all-objects','--unordered','--batch-check=%(objectname)'],repository,{maxBuffer:32*1024*1024})).split('\n'));
 const missing=[...blobs].filter(oid=>!available.has(oid));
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
  for(const row of integrated){const stat=fs.lstatSync(path.join(directory,row.name),{bigint:true});if(row.stamp!==[stat.dev,stat.ino,stat.mode,stat.uid,stat.nlink,stat.size,stat.mtimeNs,stat.ctimeNs].map(String).join(':')||await git([...longpaths,'hash-object','--',row.name],directory)!==row.blob)throw Error('Reusable Pipeline source changed during reconciliation; preserved');}
  fs.writeFileSync(path.join(parent,'integrated-source-'+randomUUID()+'.json'),JSON.stringify({source:previous.sourceCommit,target:sourceCommit,files:integrated.map(({name,blob})=>({name,blob}))})+'\n',{flag:'wx',mode:0o600});
  await git([...longpaths,'--literal-pathspecs','restore','--source=HEAD','--worktree','--',...integrated.map(row=>row.name)],directory);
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
 await git([...longpaths,'-c','core.autocrlf=false','-c','core.eol=lf','checkout','--detach',sourceCommit],directory);
 if(await git(['rev-parse','HEAD'],directory)!==sourceCommit)throw Error('Reusable Pipeline source revision differs');
 // Git for Windows may leave long tracked paths absent despite a closed checkout.
 // Never accept an incomplete source projection as the next reusable baseline.
 if(await git([...longpaths,'status','--porcelain','--untracked-files=no'],directory))throw Error('Reusable Pipeline source checkout is incomplete; preserved');
 const next=record({kind:schema.properties.kind.const,version:1,directory,repository,commonDirectory,sourceCommit,inputsSha256,owner,completedAt:new Date().toISOString()});
 const temp=receiptPath+'.'+randomUUID();fs.writeFileSync(temp,JSON.stringify(next)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,receiptPath);
 return {reused:false,layout:'reusable-v1',sourceCommit,inputsSha256};
}
module.exports={abi,buildSourceDirectory,prepareBuildSource,validateBuildSourceReceipt:record};
