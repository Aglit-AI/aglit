'use strict';
// Dedicated build checkouts. Coding stays in worktrees; only frozen commits enter here.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
function assertHeavyLease(){
 const ownerPid=Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
 const lockRoot=process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT||path.join(os.homedir(),'.aglit-ai/deploy/aglit-ai/.deploy-locks');
 const owner=JSON.parse(fs.readFileSync(path.join(lockRoot,'build.lease/owner.json')));
 let pid=process.pid,found=false;
 for(let i=0;i<20&&pid>1;i++){
  if(pid===ownerPid){found=true;break;}
  pid=Number(execFileSync('ps',['-p',String(pid),'-o','ppid='],{encoding:'utf8'}).trim());
 }
 if(!found||owner.pid!==ownerPid||owner.hostname!==os.hostname())throw Error('Dedicated release checkout requires the actual shared heavy lease');
}
const {prepareReleaseCheckout,releaseRoot}=require('./pipeline-release-checkout.cjs');
function prepareMobileReleaseCheckout(resource,sourceRoot,source,cacheRoot){
 assertHeavyLease();
 if(!['testflight','google-play'].includes(resource))throw Error('Unsupported mobile release checkout');
 const checkout=prepareReleaseCheckout({component:resource,sourceRoot,source,cacheRoot,
  includes:['packages/mobile-app','packages/types','packages/public-api-client','packages/crypto','packages/shared-ui','scripts/deploy','scripts/sync','scripts/dev','scripts/install','scripts/music','patches'],
  generatedPaths:['packages/mobile-app/ios/AglitAI.xcodeproj/project.pbxproj','packages/mobile-app/ios/AglitAI/Info.plist']});
 // Generation is cheap and source-bound. Retain dependencies and native build
 // products, but regenerate contracts for each selected revision.
 return {...checkout,needsGeneration:true,generated(){}};
}
module.exports={prepareMobileReleaseCheckout,releaseRoot,assertHeavyLease};
