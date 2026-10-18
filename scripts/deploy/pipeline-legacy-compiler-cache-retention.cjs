#!/usr/bin/env node
'use strict';
// Explicit original-worktree generated-cache recovery, never source retirement.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync,spawnSync}=require('node:child_process');
const argv=process.argv.slice(2),apply=argv.length===3&&argv[2]==='--apply';
if(![2,3].includes(argv.length)||argv[0]!=='--kind'||!['xcode','gradle','android-native-intermediates','android-bundle-intermediates'].includes(argv[1])||argv.length===3&&!apply)throw Error('Select a supported --kind and optional --apply');
const root=path.resolve(__dirname,'../..');
function custody(){
 if(process.platform!=='darwin'||os.homedir()!=='/Users/admin'||process.getuid()!==501)throw Error('Original Agle guest account required');
 const owner=path.join(os.homedir(),'.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json');
 const s=fs.lstatSync(owner),v=JSON.parse(fs.readFileSync(owner,'utf8'));
 if(!s.isFile()||s.isSymbolicLink()||s.uid!==501||s.mode&0o022||s.size>65536||v.pid!==process.ppid||v.family!=='build'||v.label!=='pipeline-legacy-compiler-cache-retention'||Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID)!==process.ppid||!execFileSync('/bin/ps',['-p',String(process.ppid),'-o','args='],{encoding:'utf8',timeout:5000}).includes(path.join(root,'scripts/deploy/with-heavy-deploy-lease.js')))throw Error('Original canonical heavy parent required');
}
custody();
const configFile=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
if(!configFile||!path.isAbsolute(configFile))throw Error('Original runner configuration required');
const config=JSON.parse(fs.readFileSync(configFile,'utf8'));
const policy=require('./pipeline-package-store.cjs');
const {pipelineRoot}=require('./pipeline-build-lane.cjs');
(async()=>{
 const close=await policy.acquireStore({store:path.join(pipelineRoot(config),'shared/package-store'),jobId:'idle-manual-compiler-cache-retention',wait:false});
 try{
  custody();
  const result=spawnSync('python3',[path.join(__dirname,'pipeline-legacy-compiler-cache-retention.py'),'--kind',argv[1],...(apply?['--apply']:[])],{encoding:'utf8',timeout:1200000,maxBuffer:262144});
  process.stdout.write(result.stdout||'');if(result.stderr)process.stderr.write(result.stderr);
  if(result.error||result.status!==0)throw Error('Selected compiler-cache recovery deferred; original source and unknown state protected');
 }finally{close();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
