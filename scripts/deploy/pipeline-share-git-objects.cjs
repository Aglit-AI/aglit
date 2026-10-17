'use strict';
// Explicit migration of one original Pipeline clone; never enrolled as a sweep.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync,spawnSync}=require('node:child_process');
const {pipelineRoot}=require('./pipeline-build-lane.cjs');
const {sourceLaneRoot}=require('./pipeline-lane-layout.cjs');
const policy=require('./pipeline-package-store.cjs');
const args=process.argv.slice(2),root=path.resolve(__dirname,'../..');
if(args.length!==5||!['--plan','--apply'].includes(args[0])||args[1]!=='--source'||args[3]!=='--expected-head'||!path.isAbsolute(args[2])||fs.realpathSync(args[2])!==args[2]||!/^[a-f0-9]{40}$/.test(args[4]))throw Error('One canonical source and frozen HEAD required');
const configPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
const config=JSON.parse(fs.readFileSync(configPath));
const source=args[2],pipeline=pipelineRoot(config);
const relative=path.relative(pipeline,source);
const tooling=/^release-tooling\/(?:runner-[a-f0-9]{40}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\/source$/.test(relative);
if(!tooling&&!/^(?:desktop|public-api|web\/(?:site|app)|mobile\/(?:ios|android)|host-app)\/darwin-arm64-node[0-9]+(?:-host-source-v4)?\/(?:source|reusable-v1\/source|sources\/[a-f0-9]{40}\/source)$/.test(relative))throw Error('Original Pipeline source required');
if([config.repo,config.runnerDependencyRoot,config.operatorConfigRoot,root].filter(Boolean).some(p=>p===source||p.startsWith(source+path.sep)))throw Error('Configured listener source is protected');
// Compiler inputs remain byte-identical and every Git object stays available.
// Unlike dependency retirement, this does not remove a compiler installation.
const lane=tooling?null:sourceLaneRoot(source,args[4]);
if(!tooling&&!lane)throw Error('Exact selected source lane required');
const marker=path.join(path.dirname(source),'source-owner.json');
if(!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,JSON.parse(fs.readFileSync(marker))))throw Error('Original source ownership unavailable');
function guard(){
 if(process.platform!=='darwin')throw Error('Original native Mac required');
 const file=path.join(os.homedir(),'.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json');
 const s=fs.lstatSync(file),owner=JSON.parse(fs.readFileSync(file));
 if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid()||s.mode&0o022||owner.pid!==process.ppid||owner.family!=='build'||Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID)!==process.ppid||!execFileSync('/bin/ps',['-p',String(process.ppid),'-o','args='],{encoding:'utf8',timeout:5000}).includes(path.join(root,'scripts/deploy/with-heavy-deploy-lease.js')))throw Error('Original machine-heavy lease required');
 if(lane){try{fs.lstatSync(path.join(lane,'.build-lock'));throw Error('Selected lane is occupied or uncertain');}catch(error){if(error.code!=='ENOENT')throw error;}}
}
(async()=>{
 guard();const close=await policy.acquireStore({store:path.join(pipeline,'shared/package-store'),jobId:'explicit-shared-git-migration',wait:false});
 try{
  guard();const r=spawnSync('python3',[path.join(__dirname,'pipeline-share-git-objects.py'),...args,'--config',configPath],{env:{...process.env,AGLIT_GIT_MIGRATION_NODE:process.execPath},encoding:'utf8',timeout:1300000,maxBuffer:131072});
  process.stdout.write(r.stdout||'');if(r.stderr)process.stderr.write(r.stderr.slice(-2000));
  if(r.error||r.status!==0)throw Error('Git object migration deferred; original history preserved');
 }finally{close();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
