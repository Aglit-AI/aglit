'use strict';
// Explicit operator local-release fallback. Never represents a Pipeline job.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function readScope(){
 if(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID||process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION||process.env.AGLIT_IOS_CLI_CLOUD_SCOPE||process.env.AGLIT_IOS_RETAINED_RELEASE_RECEIPT)throw Error('Local CLI scope cannot impersonate another release path');
 const file=process.env.AGLIT_IOS_CLI_LOCAL_SCOPE;
 if(!file||!path.isAbsolute(file))throw Error('Explicit local CLI release scope required');
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)||st.size>8192)throw Error('Unsafe local release scope');
 const r=JSON.parse(fs.readFileSync(file));
 if(Object.keys(r).sort().join(',')!=='allowAppStoreReview,build,createdAt,expiresAt,internalGroupIds,kind,output,runId,source,version'||r.kind!=='ios-cli-local-v1'||!/^[a-f0-9-]{36}$/.test(r.runId)||!/^[a-f0-9]{40}$/.test(r.source)||!/^\d+\.\d+\.\d+$/.test(r.version)||!/^\d+$/.test(r.build)||typeof r.allowAppStoreReview!=='boolean'||!Array.isArray(r.internalGroupIds)||!r.internalGroupIds.length||r.internalGroupIds.some(id=>!/^[a-f0-9-]{36}$/.test(id))||!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.expiresAt)||r.createdAt>Date.now()||r.expiresAt<Date.now()||r.expiresAt-r.createdAt>7200000||!path.isAbsolute(r.output)||path.join(r.output,'operator-scope.json')!==file||r.output===root||r.output.startsWith(root+path.sep)||fs.realpathSync(r.output)!==r.output)throw Error('Invalid local release scope');
 if(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==r.source||process.env.AGLIT_DEPLOY_SOURCE_REVISION!==r.source)throw Error('Local release source changed');
 const app=JSON.parse(fs.readFileSync(path.join(root,'packages/mobile-app/app.json'))).expo;
 if(app.ios.bundleIdentifier!=='ai.aglit.mobile'||app.version!==r.version||String(app.ios.buildNumber)!==r.build)throw Error('Local native version changed');
 return r;
}
function authorizeCliLocalCompile(output){
 const scope=readScope();if(scope.output!==output)throw Error('Compiler output exceeds local release scope');
 return {authorized:true,executionKind:'operator-local',scope};
}
function authorizeCliLocalIos(args=process.argv.slice(2)){
 const scope=readScope(),out=path.join(scope.output,'ios');
 const option=key=>{const i=args.indexOf(key);return i<0?null:args[i+1];};
 if(option('--output-dir')!==out||!args.includes('--skip-git')||args.some(a=>['--agentic-submit','--clear-superseded-releases','--submit-beta-review'].includes(a)))throw Error('iOS action exceeds local release scope');
 if(args.includes('--build-only')){
  if(!args.includes('--skip-version-bump')||args.includes('--upload-only')||args.includes('--submit-only')||option('--import-unsigned-archive')!==path.join(scope.output,'native/unpacked/AglitAI.xcarchive'))throw Error('Only the exact locally compiled archive may be exported');
 }else{
  const receipt=JSON.parse(fs.readFileSync(path.join(scope.output,'local-export-admission.json')));
  if(receipt.source!==scope.source||receipt.runId!==scope.runId||receipt.ipaSha256!==hash(path.join(out,'AglitAI.ipa')))throw Error('Signed local artifact changed');
  if(args.includes('--submit-only')){
   if(!scope.allowAppStoreReview||!args.includes('--submit-for-review')||!args.includes('--no-testflight')||args.includes('--upload-only'))throw Error('App Store review exceeds local scope');
  }else if(!args.includes('--upload-only')||!args.includes('--no-submit-for-review')||!args.includes('--no-submit-beta-review')||!args.includes('--testflight')||option('--testflight-groups')!==scope.internalGroupIds.join(','))throw Error('Upload exceeds existing internal TestFlight scope');
 }
 return {authorized:true,executionKind:'operator-local',scope};
}
function sealLocalExport(output){
 const r=readScope();if(output!==r.output)throw Error('Wrong local release output');
 fs.writeFileSync(path.join(output,'local-export-admission.json'),JSON.stringify({source:r.source,runId:r.runId,ipaSha256:hash(path.join(output,'ios/AglitAI.ipa'))})+'\n',{flag:'wx',mode:0o600});
}
module.exports={authorizeCliLocalCompile,authorizeCliLocalIos,sealLocalExport};
