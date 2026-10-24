'use strict';
// Build admission allocates an immutable marketing identity. Deploy only reads it.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const policy=require('./mobile-release-version.cjs');
const {readReleaseWindow,compareVersion}=require('./ios-release-window.cjs');
const {createAppleReadClient}=require('./pipeline-mobile-stores.cjs');
function operatorRoot(root){
 // Native package worktrees carry root release helpers, not the controller app.
 // Read its existing private binding without loading command/capacity machinery.
 const explicit=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
 const file=explicit||path.join(os.homedir(),'.aglit-ai/pipeline/config.json');
 if(!path.isAbsolute(file))throw Error('Absolute existing mobile operator configuration required');
 const held=files.read(file);
 if(!held){if(explicit)throw Error('Existing mobile operator configuration unavailable');return root;}
 let config;try{config=JSON.parse(held.bytes);}catch{throw Error('Existing mobile operator configuration invalid');}
 if(!config||typeof config!=='object'||Array.isArray(config))throw Error('Existing mobile operator configuration invalid');
 const selected=config.operatorConfigRoot??config.repo??root;
 if(typeof selected!=='string'||!path.isAbsolute(selected)||path.normalize(selected)!==selected)throw Error('Absolute original mobile operator root required');
 files.directory(selected);files.unchanged(file,held);return selected;
}
async function allocateMobileVersion(root,source,platform){
 if(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==source)throw Error('Mobile version allocation requires the exact admitted Package CD release source');
 const continuous=true;
 const unchanged=()=>{
  files.directory(root);
  const git=args=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false',...args],{cwd:root,encoding:'utf8',timeout:5000,maxBuffer:65536,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0'}}).trim();
  if(git(['rev-parse','HEAD'])!==source||git(['rev-parse','--show-toplevel'])!==root||git(['status','--porcelain','--untracked-files=no']))throw Error('Committed mobile allocation source changed');
 };
 unchanged();
 const previous=policy.readVersionAllocation(root,source,platform);
 const policyVersion=policy.mobileVersion(root,source,continuous);
 let baseline=null;
 if(platform==='ios'){
  const window=await readReleaseWindow(createAppleReadClient(operatorRoot(root)));
  // Building and TestFlight do not replace the App Store release. Reconcile
  // its pending submission only after the new uploaded build is processed.
  if(!window.eligible&&window.reason!=='existing-app-store-version')throw Error('App Store release eligibility unavailable');
  baseline=window.baseline;
 }
 if(previous){
  if(previous.value.continuous!==continuous||baseline&&compareVersion(previous.value.version,baseline.version)<=0)throw Error('Saved mobile allocation is obsolete; preserve it and build newer committed source');
  unchanged();files.unchanged(previous.file,previous.held);return previous.value.version;
 }
 const version=policy.plannedMobileVersion(policyVersion,baseline?.version),file=policy.allocationFile(root,source,platform);
 const state=path.join(root,'.deploy-state');
 try{fs.mkdirSync(state,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}files.directory(state);
 for(const directory of [path.dirname(path.dirname(file)),path.dirname(file)]){await files.privateDirectory(directory);files.syncDirectory(path.dirname(directory));}
 const value={kind:'aglit-mobile-version-allocation-v1',source,platform,continuous,policyVersion,version,baseline,createdAt:Date.now()};
 unchanged();
 try{files.exclusive(file,Buffer.from(JSON.stringify(value)+'\n'));}
 catch(error){if(error.code!=='EEXIST')throw error;}
 const saved=policy.readVersionAllocation(root,source,platform);
 unchanged();
 if(!saved||saved.value.continuous!==continuous||saved.value.version!==version)throw Error('Mobile version allocation changed; preserve both occurrences');
 return saved.value.version;
}
module.exports={allocateMobileVersion};
