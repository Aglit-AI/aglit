'use strict';
// A bounded operator CLI fallback, separate from Pipeline jobs and leases.
// The caller must already have explicit human authorization for this release.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
function option(args,key){const i=args.indexOf(key);return i<0?null:args[i+1];}
function readScope(benchmark=false){
 if(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID||process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION||process.env.AGLIT_IOS_RETAINED_RELEASE_RECEIPT)throw Error('CLI scope cannot impersonate a Pipeline or retained release');
 const file=process.env.AGLIT_IOS_CLI_CLOUD_SCOPE;
 if(!file||!path.isAbsolute(file))throw Error('Explicit operator CLI release scope is required');
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(file)!==file||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||stat.size>8192)throw Error('Unsafe operator CLI release scope');
 const r=JSON.parse(fs.readFileSync(file,'utf8'));
 const expectedKeys=benchmark?'build,createdAt,expiresAt,kind,output,runId,source,version':'build,createdAt,expiresAt,internalGroupIds,kind,output,runId,source,version';
 if(Object.keys(r).sort().join(',')!==expectedKeys||r.kind!==(benchmark?'ios-cli-benchmark-v1':'ios-cli-cloud-v1')||! /^[a-f0-9-]{36}$/.test(r.runId)||! /^[a-f0-9]{40}$/.test(r.source)||! /^\d+\.\d+\.\d+$/.test(r.version)||! /^\d+$/.test(r.build)||!path.isAbsolute(r.output)||path.join(r.output,'operator-scope.json')!==file||r.output===root||r.output.startsWith(root+path.sep)||!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.expiresAt)||r.createdAt>Date.now()||r.expiresAt<Date.now()||r.expiresAt-r.createdAt>7200000||(!benchmark&&(!Array.isArray(r.internalGroupIds)||!r.internalGroupIds.length||r.internalGroupIds.some(id=>! /^[a-f0-9-]{36}$/.test(id)))))throw Error('Invalid or expired operator CLI release scope');
 if(fs.realpathSync(r.output)!==r.output||execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==r.source||process.env.AGLIT_DEPLOY_SOURCE_REVISION!==r.source)throw Error('Operator CLI source changed');
 const app=JSON.parse(fs.readFileSync(path.join(root,'packages/mobile-app/app.json'),'utf8')).expo;
 if(app.ios?.bundleIdentifier!=='ai.aglit.mobile'||app.version!==r.version||String(app.ios.buildNumber)!==r.build)throw Error('Operator CLI native version changed');
 return r;
}
function authorizeCliCloud(output){
 const scope=readScope();
 if(scope.output!==output)throw Error('Cloud compilation exceeds operator CLI output scope');
 return {authorized:true,executionKind:'operator-cli',scope};
}
function authorizeCliBenchmark(output){
 const scope=readScope(true);
 if(scope.output!==output)throw Error('Unsigned measurement exceeds its output scope');
 return {authorized:true,executionKind:'operator-cli-benchmark',scope};
}
function authorizeCliIos(args=process.argv.slice(2)){
 const r=readScope();
 if(option(args,'--output-dir')!==path.join(r.output,'ios')||!args.includes('--skip-git')||args.some(a=>['--submit-for-review','--submit-only','--agentic-submit','--clear-superseded-releases','--submit-beta-review'].includes(a)))throw Error('iOS operation exceeds operator CLI release scope');
 if(args.includes('--build-only')){
  if(!args.includes('--skip-version-bump')||args.includes('--upload-only')||option(args,'--import-unsigned-archive')!==path.join(r.output,'cloud/unpacked/AglitAI.xcarchive'))throw Error('Only the bound unsigned archive may be exported');
 }else if(!args.includes('--upload-only')||!args.includes('--no-submit-for-review')||!args.includes('--no-submit-beta-review')||!args.includes('--testflight')||option(args,'--testflight-groups')!==r.internalGroupIds.join(','))throw Error('Only the bound existing internal TestFlight groups are authorized');
 const cloud=path.join(r.output,'cloud');
 const receipt=JSON.parse(fs.readFileSync(path.join(cloud,'build.json'),'utf8'));
 const download=JSON.parse(fs.readFileSync(path.join(cloud,'download.json'),'utf8'));
 if(!/^[a-f0-9]{40}$/.test(receipt.source)||receipt.version!==r.version||String(receipt.build)!==r.build||download.source!==receipt.source||download.id!==receipt.id||require('./pipeline-unsigned-archive.cjs').fileHash(path.join(cloud,'native-archive.tar.gz'))!==download.sha256)throw Error('Operator CLI unsigned archive changed');
 // Reuse verified native bytes only when a later reviewed revision changes
 // release tooling; any application/native input change requires a new build.
 if(receipt.source!==r.source){
  execFileSync('git',['merge-base','--is-ancestor',receipt.source,r.source],{cwd:root});
  execFileSync('git',['diff','--quiet',receipt.source,r.source,'--','packages/mobile-app',':(exclude)packages/mobile-app/scripts/deploy-ios.js'],{cwd:root});
 }
 return {authorized:true,executionKind:'operator-cli',scope:r,...(receipt.source!==r.source?{resume:{source:receipt.source}}:{})};
}
module.exports={authorizeCliCloud,authorizeCliIos,authorizeCliBenchmark};
