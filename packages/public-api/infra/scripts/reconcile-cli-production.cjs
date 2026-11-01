#!/usr/bin/env node
'use strict';
// Explicit recovery for a closed, authorized CLI publication. Provider reads and
// local reconciliation only: no uploads, ingress changes, secrets or fake jobs.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../../../..');
const files=require('../../../../scripts/deploy/package-receipt-files.cjs');
const {execFileSync}=require('node:child_process');
const {assertCliPublicationQuiescent}=require('./cli-publication-quiescence.cjs');
const proof=require('./production-evidence.cjs');
const need=value=>{if(!value)proof.fail();};
async function main(){
  const [mode,operationId,intentSha256,operatorSourceCommit,...extra]=process.argv.slice(2);
  need(!extra.length&&['inspect','apply'].includes(mode)&&proof.uuid.test(operationId||'')&&/^[a-f0-9]{64}$/.test(intentSha256||'')&&proof.sha.test(operatorSourceCommit||'')&&process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION===undefined&&process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID===undefined);
  process.chdir(root);
  need(await require('../../../../scripts/deploy/verify-public-api-release-source.cjs').verifyReleaseSource(root)===operatorSourceCommit);
  const git=args=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false',...args],{cwd:root,timeout:10000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
  const capsule=path.join(root,'.deploy-state/public-api-production',operationId),intentFile=path.join(capsule,'intent.json'),held=files.read(intentFile);need(held&&held.sha256===intentSha256);
  const intent=JSON.parse(held.bytes);need(intent.id===operationId&&intent.snapshot?.directory===root&&proof.equal(intent.snapshot.owner,proof.owner())&&proof.sha.test(intent.snapshot.sourceCommit||''));
  // Authenticate the retained public source/artifact descriptors against their
  // original Git revision, even though the recovery tooling is a newer revision.
  for(const authored of intent.snapshot.authored){need(typeof authored.path==='string'&&!path.isAbsolute(authored.path)&&!authored.path.split('/').includes('..'));need(files.hash(git(['show',intent.snapshot.sourceCommit+':'+authored.path]))===authored.sha256);}
  const assertNativeClosure=()=>{
    need(git(['rev-parse','HEAD']).toString().trim()===operatorSourceCommit&&!git(['status','--porcelain','--untracked-files=normal']).length);files.unchanged(intentFile,held);
    // Executable recovery inputs must be committed; an edited local helper may
    // not provide its own process-absence claim.
    for(const name of ['reconcile-cli-production.cjs','cli-publication-quiescence.cjs','production-receipt.cjs','production-evidence.cjs']){
      const relative='packages/public-api/infra/scripts/'+name;need(proof.read(path.join(root,relative),262144).equals(git(['show',operatorSourceCommit+':'+relative])));
    }
    return {kind:'aglit-public-api-cli-quiescence-v1',operationId,sourceCommit:intent.snapshot.sourceCommit,operatorSourceCommit,...assertCliPublicationQuiescent(root),observedAt:Date.now()};
  };
  const result=await require('./production-receipt.cjs').reconcilePendingPublication({operationId,intentSha256,apply:mode==='apply',assertNativeClosure});
  console.log(JSON.stringify({...result,operatorSourceCommit}));
}
main().catch(error=>{console.error(JSON.stringify({kind:'public-api-cli-reconciliation-held',code:error.name==='TimeoutError'?'provider-timeout':'evidence-unconfirmed'}));process.exitCode=1;});
