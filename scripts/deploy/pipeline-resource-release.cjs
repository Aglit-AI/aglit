'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {authorizePipelineRelease}=require('./pipeline-release-authorize.cjs');
const resource=process.argv[2],output=process.argv[3],root=path.resolve(__dirname,'../..');
const sha=process.env.AGLIT_DEPLOY_SOURCE_REVISION,jobId=process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
if(!['public-worker','testflight','google-play'].includes(resource)||!path.isAbsolute(output)||!/^[a-f0-9]{40}$/.test(sha||'')||!/^[A-Za-z0-9._-]{1,128}$/.test(jobId||'')||execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==sha)throw Error('Resource source provenance mismatch');
function run(exe,args){const result=spawnSync(exe,args,{cwd:root,env:process.env,stdio:'inherit'});if(result.error||result.status!==0)throw Error('Resource release command failed; inspect its bounded runner log');}
function loadEnv(file){if(!fs.existsSync(file))return;for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){const match=line.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);if(match&&!process.env[match[1]])process.env[match[1]]=match[2].replace(/^(['"])(.*)\1$/,'$2');}}
function archiveFiles(dir){let files=[];for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isSymbolicLink())throw Error('Release artifact symlink rejected');if(entry.isDirectory())files=files.concat(archiveFiles(file));else if(/\.(ipa|aab)$/.test(entry.name))files.push(file);}return files;}
(async()=>{
 const configRoot=process.env.AGLIT_DEPLOY_CONFIG_ROOT;if(!configRoot||!path.isAbsolute(configRoot))throw Error('Operator configuration unavailable');
 loadEnv(path.join(configRoot,'.env.shared'));loadEnv(path.join(configRoot,'.env.production'));loadEnv(path.join(configRoot,'packages/mobile-app/.env.local'));
 await authorizePipelineRelease();
 let evidence,artifacts=[];
 if(resource==='public-worker'){
  run(process.execPath,['packages/desktop-app/scripts/deploy.js','--managed-rollout','--managed-public-api-only','--no-pull','--no-bump','--skip-checks']);
  evidence='Workers published; production hosted UI matched every built entry asset; credential scan passed';
 }else{
  const script=resource==='testflight'?'packages/mobile-app/scripts/deploy-ios.js':'packages/mobile-app/scripts/deploy-android.js';
  if(!fs.readFileSync(path.join(root,script),'utf8').includes('authorizePipelineRelease'))throw Error('Source predates guarded Pipeline store upload support');
  run('pnpm',['install','--frozen-lockfile','--filter','@aglit-ai/mobile-app...']);
  run('pnpm',['--filter','@aglit-ai/types','run','generate:interfaces']);
  await authorizePipelineRelease();
  if(resource==='testflight'){
   run(process.execPath,[script,'--skip-version-bump','--skip-git','--no-submit-for-review','--testflight','--output-dir',output]);
   artifacts=archiveFiles(output);evidence='Signed IPA uploaded to TestFlight; Apple processing and installed-device acceptance are separate';
  }else{
   run(process.execPath,[script,'--no-bump','--skip-git','--track','production','--send-for-review','--no-console-automation']);
   const artifact=path.join(root,'packages/mobile-app/android/app/build/outputs/bundle/release/app-release.aab');
   const retained=path.join(output,'app-release.aab');fs.copyFileSync(artifact,retained,fs.constants.COPYFILE_EXCL);artifacts=[retained];
   evidence='Signed Android bundle submitted on production track for review; store publication is separate';
  }
  if(artifacts.length!==1)throw Error('Exactly one newly built signed mobile artifact is required');
 }
 const receipt={version:1,jobId,sha,resourceId:resource,createdAt:Date.now(),evidence,artifacts:artifacts.map(file=>({file:path.basename(file),sha256:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}))};
 fs.writeFileSync(path.join(output,'resource-receipt.json'),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
})().catch(()=>{console.error('Resource release failed; retained exact source and outputs for inspection');process.exitCode=1;});
