'use strict';
// Package-owned platform selection. Host OS is not release artifact identity.
const path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const custody=require('./package-receipt-custody.cjs');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const {assertRecordedVersion}=require('../../../scripts/deploy/mobile-release-version.cjs');
const need=(value,message)=>{if(!value)throw Error(message);};
async function savedPackagePlatform(root,expectedSource){
 files.directory(root);
 const git=args=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false',...args],{cwd:root,encoding:'utf8',timeout:5000,maxBuffer:65536,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0'}}).trim();
 const source=expectedSource??git(['rev-parse','HEAD']);
 const verifySource=()=>need(/^[a-f0-9]{40}$/.test(source)&&git(['rev-parse','--show-toplevel'])===root&&git(['rev-parse','HEAD'])===source&&!git(['status','--porcelain','--untracked-files=no'])&&
  (process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===undefined||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source),'Exact saved mobile source required');
 verifySource();const matches=[],held=[];
 for(const platform of ['ios','android']){
  const file=path.join(root,'.deploy-state/mobile-app-'+platform+'-package.json'),receipt=custody.read(file);
  held.push({file,receipt});
  if(!receipt)continue;
  let built;try{built=JSON.parse(receipt.bytes);}catch{throw Error('Saved mobile package receipt is invalid');}
  custody.validateBuild(built);
  if(built.source!==source)continue;
  need(built.platform===platform,'Saved mobile package platform differs');
  matches.push({platform,built});
 }
 need(matches.length===1,'Use an explicit --ios or --android selector when no unique exact-source saved mobile build exists');
 const {platform,built}=matches[0];
 assertRecordedVersion(root,source,built.version,{platform,continuous:process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===undefined?undefined:true});
 const output=path.join(os.homedir(),'.aglit-ai/pipelines/release-artifacts',platform);
 need(path.relative(output,built.directory)==='current'||/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(path.relative(output,built.directory)),'Original mobile output directory required');
 files.directory(output);files.directory(built.directory);
 need(await custody.digestArtifact(built.artifact)===built.sha256,'Saved mobile artifact differs');
 verifySource();for(const {file,receipt}of held){const current=custody.read(file);need(receipt?current?.stamp===receipt.stamp&&current.bytes.equals(receipt.bytes):current===null,'Saved mobile package selection changed');}
 return platform;
}
module.exports={savedPackagePlatform};
