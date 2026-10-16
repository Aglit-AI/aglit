#!/usr/bin/env node
'use strict';
// Invoked only by the existing idle build listener, inside the canonical machine
// heavy lease. No scheduler, alternate owner, process termination or rm fallback.
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const config=JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG,'utf8'));
if(process.platform!=='darwin'||!path.isAbsolute(config.repo)||!path.isAbsolute(config.stateDirectory))throw Error('Automatic retention needs verified macOS paths');
const endpoint='https://pipeline.aglit.ai/api/pipeline/runner';
const token=fs.readFileSync(config.buildCredentialPath,'utf8').trim();
const ingress=fs.readFileSync(config.ingressCredentialPath,'utf8').trim();
async function api(body){
 const response=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':ingress,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw Error('Retention authorization unavailable ('+response.status+')');
 return response.json();
}
(async()=>{
 const {nativePackageManager}=require('./native-package-manager.cjs');
 const {pipelineRoot}=require('./pipeline-build-lane.cjs');
 const store=path.join(pipelineRoot(config),'shared','package-store');
 if(fs.existsSync(store))await require('./pipeline-package-store.cjs').retireStore({store,pm:nativePackageManager('pnpm'),run:async(executable,args,options)=>{
  const result=spawnSync(executable,args,{encoding:'utf8',timeout:options.timeout,maxBuffer:256000});
  if(result.error||result.status!==0)throw Error('Supported pnpm store retirement failed; no deletion fallback');
  process.stdout.write(result.stdout||'');
 }});
 require('./pipeline-tooling-retention.cjs').retireTooling(config);
 const {jobs}=await api({action:'retention-candidates'});
 if(!Array.isArray(jobs)||jobs.length>100)throw Error('Invalid retention candidates');
 const root=path.join(config.stateDirectory,'automatic-retention');
 if(fs.existsSync(root)&&(!fs.lstatSync(root).isDirectory()||fs.lstatSync(root).isSymbolicLink()))throw Error('Unsafe retention evidence directory');
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 let inspected=0;
 for(const job of jobs){
  if(!job||Object.keys(job).some(k=>!['jobId','sha','updatedAt'].includes(k))||! /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.jobId)||! /^[a-f0-9]{40}$/.test(job.sha)||!Number.isSafeInteger(job.updatedAt))throw Error('Invalid retention owner');
  const candidate=path.join(config.stateDirectory,'candidates',job.jobId);
  // This collector supports only old dependency-only candidates. Archives,
  // receipts, unknown content and current external build workspaces stay pinned.
  if(!fs.existsSync(candidate)||!fs.lstatSync(candidate).isDirectory()||fs.lstatSync(candidate).isSymbolicLink())continue;
  const children=fs.readdirSync(candidate);if(children.length!==1||children[0]!=='source')continue;
  if(++inspected>4)break;
  const owner=await api({action:'retention-authorize',jobId:job.jobId,expectedUpdatedAt:job.updatedAt});
  if(owner.jobId!==job.jobId||owner.sha!==job.sha||owner.action!=='build'||owner.status!=='failed'||owner.authority!=='authenticated-pipeline-runner'||owner.evidence!==endpoint+'#'+job.jobId||typeof owner.observedAt!=='number'||Math.abs(Date.now()/1000-owner.observedAt)>60)throw Error('Invalid retention authorization');
  const observation=path.join(root,Date.now()+'-'+job.jobId+'.json');
  fs.writeFileSync(observation,JSON.stringify(owner)+'\n',{flag:'wx',mode:0o600});
  const result=spawnSync('python3',[path.join(__dirname,'pipeline-failed-candidate-retention.py'),'--repo',config.repo,'--state-directory',config.stateDirectory,'--owner-observation',observation,'--apply'],{encoding:'utf8',timeout:240000,maxBuffer:256000});
  // Guard refusals are recorded by the canonical collector and never bypassed.
  if(result.error)throw Error('Retention collector unavailable');
  process.stdout.write(result.stdout||'');
  if(result.stderr)process.stderr.write(result.stderr.slice(-2000));
 }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
