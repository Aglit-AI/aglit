'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{StringDecoder}=require('node:string_decoder');
const storage=require('../scripts/package-cd-storage.cjs');
const {pipelineGitEnvironment}=require('../../../scripts/deploy/pipeline-git-environment.cjs');
const {verifyManifest}=require('./pipeline-controller-manifest.cjs');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function createControllerSourcePreparer({repositoryDirectory,stateRoot,worktreeHelper}){
 if(process.platform==='win32')throw Error('Native Windows controller preparation custody is not installed');
 const repository=fs.realpathSync(repositoryDirectory),root=path.resolve(stateRoot,'controller-generations');
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 const helper=worktreeHelper||[path.resolve(__dirname,'../../../scripts/dev/create-task-worktree.py'),path.join(__dirname,'pipeline-resources/create-task-worktree.py')].find(file=>fs.existsSync(file));
 if(!helper)throw Error('Canonical controller source preparation helper unavailable');
 const environment={...pipelineGitEnvironment(process.env),GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0',ELECTRON_RUN_AS_NODE:'1'};
 function privateRead(file){
  const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>2*1024*1024||s.uid!==process.getuid()||(s.mode&0o077))throw Error('Private controller preparation receipt required');
  return JSON.parse(fs.readFileSync(file,'utf8'));
 }
 function write(file,value){const temporary=file+'.'+crypto.randomUUID()+'.tmp';fs.writeFileSync(temporary,JSON.stringify(value),{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}
 async function run(command,args,cwd,{capture=false,env=environment}={}){
  const file=path.join(root,'job-'+digest({command,args,cwd})+'.json');
  if(fs.existsSync(file)&&['running','interrupted'].includes(privateRead(file).status))throw Error('Unresolved controller preparation preserved; automatic replay denied');
  const receipt={status:'running',startedAt:new Date().toISOString()};write(file,receipt);
  let started=false,finished=false,output='',bytes=0;const decoder=new StringDecoder('utf8');
  try{
   started=true;
   await storage.run(command,args,{cwd,env,stdio:'inherit',shell:false,windowsHide:true},storage.configuration(cwd,stateRoot),undefined,(stream,data)=>{
    if(capture&&stream==='stdout'){bytes+=data.length;if(bytes<=4*1024*1024)output+=decoder.write(data);}
   },false);
   finished=true;
   write(file,{...receipt,status:'succeeded',completedAt:new Date().toISOString()});
   if(bytes>4*1024*1024)throw Error('Controller preparation evidence exceeds bound');
   return output+decoder.end();
  }catch(error){
   const closed=finished||!started||error.packageCommandClosed===true||error.packageCommandStarted===false;
   write(file,{...receipt,status:closed?'failed':'interrupted',completedAt:new Date().toISOString()});throw Error(closed?'Controller preparation failed before confirmed activation':'Controller preparation closure unconfirmed; original process preserved');
  }
 }
 async function prepare(previousSourceCommit){
  // get-url applies local credential transport rewrites; authenticate the
  // configured repository identity before allowing those existing rewrites.
  const remote=(await run('git',['config','--get','remote.origin.url'],repository,{capture:true})).trim();
  if(!['git@github.com:Aglit-AI/monorepo.git','ssh://git@github.com/Aglit-AI/monorepo.git','https://github.com/Aglit-AI/monorepo.git'].includes(remote))throw Error('Only the fixed trusted Aglit controller repository may update installed controller code');
  await run('git',['fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','origin','+refs/heads/master:refs/aglit-pipeline-controller/master'],repository);
  const commit=(await run('git',['rev-parse','refs/aglit-pipeline-controller/master^{commit}'],repository,{capture:true})).trim();
  if(!/^[a-f0-9]{40}$/.test(commit))throw Error('Trusted controller source unavailable');
  if(previousSourceCommit){if(!/^[a-f0-9]{40}$/.test(previousSourceCommit))throw Error('Invalid previous controller revision');await run('git',['merge-base','--is-ancestor',previousSourceCommit,commit],repository);}
  const home=path.join(root,commit),source=path.join(home,'source'),cached=path.join(home,'candidate.json');
  if(fs.existsSync(cached)){
   const candidate=privateRead(cached);
   if(candidate.root!==source||candidate.manifest?.sourceCommit!==commit)throw Error('Cached controller source binding differs');
   const actual=(await run('git',['rev-parse','HEAD'],source,{capture:true})).trim();
   if(actual!==commit)throw Error('Cached controller Git revision differs');
   await run('git',['diff-index','--quiet','HEAD','--'],source);
   verifyManifest(candidate.root,candidate.manifest);return candidate;
  }
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  if(!fs.existsSync(source)){
   const includes=['packages/pipeline-app','packages/host-setup-shared','packages/types','scripts/deploy','scripts/dev','scripts/install'];
   // Materializing the selected sparse files can require legitimate promisor
   // blob downloads. This allocating operation already holds native capacity.
   const materializationEnvironment={...environment};delete materializationEnvironment.GIT_NO_LAZY_FETCH;
   await run('python3',[helper,source,'--repo',repository,'--branch','pipeline-controller/'+commit,'--base',commit,...includes.flatMap(name=>['--include',name])],repository,{env:materializationEnvironment});
  }
  const actual=(await run('git',['rev-parse','HEAD'],source,{capture:true})).trim();
  if(actual!==commit)throw Error('Retained controller source differs from requested commit');
  await run('git',['diff-index','--quiet','HEAD','--'],source);
  const cache=path.join(home,'cache');fs.mkdirSync(cache,{recursive:true,mode:0o700});
  await run(process.execPath,[path.join(source,'packages/pipeline-app/scripts/install-pipeline-dependencies.cjs'),'--package','@aglit-ai/pipeline-app'],source,{env:{...environment,AGLIT_PIPELINE_CACHE_DIRECTORY:cache}});
  await run(process.execPath,[path.join(source,'packages/pipeline-app/scripts/build-controller-generation.cjs')],source);
  await run('git',['diff-index','--quiet','HEAD','--'],source);
  const manifest=privateRead(path.join(source,'packages/pipeline-app/dist/controller/manifest.json'));
  const candidate={root:source,manifest};verifyManifest(source,manifest);write(cached,candidate);return candidate;
 }
 return {prepare};
}
module.exports={createControllerSourcePreparer};
