'use strict';
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
// This opt-in admits qualification only; production source admission is unchanged.
async function verifyStagingSource(root,env=process.env){
 const ref=env.AGLIT_STAGING_QUALIFICATION_REF,pinned=env.AGLIT_STAGING_QUALIFICATION_COMMIT;
 if(pinned!==undefined&&(ref!=='refs/heads/dev-swarm'||! /^[a-f0-9]{40}$/.test(pinned)))throw Error('Exact qualification commit requires the pushed dev-swarm ref');
 if(ref===undefined)return {sourceSha:await require('../deploy/verify-public-api-release-source.cjs').verifyReleaseSource(root,env),sourceMode:'integrated-master',sourceRef:'refs/heads/master'};
 if(ref!=='refs/heads/dev-swarm'&&!/^refs\/heads\/review\/[a-z0-9][a-z0-9._-]*$/.test(ref))throw Error('Explicit pushed dev-swarm or review qualification ref required');
 for(const key of ['AGLIT_PIPELINE_RELEASE_AUTHORIZATION','AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_DEPLOY_SOURCE_REVISION'])if(env[key]!==undefined)throw Error('Qualification cannot carry release authorization');
 const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:60000,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0'}}).trim();
 if(fs.realpathSync(git(['rev-parse','--show-toplevel']))!==fs.realpathSync(root))throw Error('Original qualification Git root required');
 if(!['git@github.com:Aglit-AI/monorepo.git','https://github.com/Aglit-AI/monorepo.git','ssh://git@github.com/Aglit-AI/monorepo.git'].includes(git(['remote','get-url','origin'])))throw Error('Original Aglit remote required');
 const tip=name=>{
  const lines=git(['ls-remote','--exit-code','origin',name]).split('\n');
  if(lines.length!==1)throw Error('Exact remote reference required');
  const [sha,actual]=lines[0].split('\t');
  if(actual!==name||! /^[a-f0-9]{40}$/.test(sha))throw Error('Exact remote reference required');
  return sha;
 };
 const remoteSha=tip(ref),sourceSha=pinned||remoteSha,master=tip('refs/heads/master');
 if(git(['rev-parse','HEAD'])!==sourceSha||git(['status','--porcelain','--untracked-files=normal']))throw Error('Clean exact pushed qualification source required');
 git(['fetch','--quiet','--no-auto-maintenance','--no-recurse-submodules','--no-write-fetch-head','--no-tags','--refmap=','origin',master,remoteSha]);
 git(['merge-base','--is-ancestor',master,sourceSha]);
 // A frozen qualification build consumes an actual published ancestor, never a fabricated
 // release ID. Concurrent pushes may advance dev-swarm without changing these inputs.
 git(['merge-base','--is-ancestor',sourceSha,remoteSha]);
 if(tip(ref)!==remoteSha||tip('refs/heads/master')!==master)throw Error('Qualification references changed during admission');
 return {sourceSha,sourceMode:'qualification-ref',sourceRef:ref};
}
module.exports={verifyStagingSource};
