'use strict';
const fs=require('node:fs');
async function authorizePipelineRelease(){
 const file=process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION;
 if(!file)return;
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077)!==0)throw Error('Unsafe Pipeline release authorization');
 const value=JSON.parse(fs.readFileSync(file,'utf8'));
 if(!value||Object.keys(value).some(k=>!['jobId','lease','configPath'].includes(k))||!['jobId','lease'].every(k=>typeof value[k]==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(value[k])))throw Error('Invalid Pipeline release authorization');
 const expectedJob=process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
 if(expectedJob&&value.jobId!==expectedJob)throw Error('Pipeline release job mismatch');
 const config=JSON.parse(fs.readFileSync(value.configPath,'utf8'));
 const token=fs.readFileSync(config.buildCredentialPath,'utf8').trim(),ingress=fs.readFileSync(config.ingressCredentialPath,'utf8').trim();
 let response;
 // A transport failure cannot authorize a side effect. Retry the same lease
 // boundedly; explicit denial, changed ownership and invalid responses stop.
 for(let attempt=0;attempt<3;attempt++){
  try{response=await fetch('https://pipeline.aglit.ai/api/pipeline/runner',{method:'POST',headers:{Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':ingress,'Content-Type':'application/json'},body:JSON.stringify({action:'authorize',jobId:value.jobId,lease:value.lease}),signal:AbortSignal.timeout(20000)});break;}
  catch(error){if(attempt===2||!(error instanceof TypeError||['TimeoutError','AbortError'].includes(error?.name)))throw Error('Pipeline release authorization transport unavailable; retained outputs remain protected');await new Promise(resolve=>setTimeout(resolve,1000*(attempt+1)));}
 }
 if(!response.ok)throw Error('Pipeline release authorization denied; no upload started');
 const result=await response.json();if(result.authorized!==true)throw Error('Pipeline release authorization unconfirmed');
 return {...result,artifactDirectory:config.artifactDirectory,repo:config.repo,stateDirectory:config.stateDirectory,buildDirectory:config.buildDirectory,releasePipelineDirectory:config.releasePipelineDirectory,githubExecutable:config.githubExecutable};
}
module.exports={authorizePipelineRelease};
