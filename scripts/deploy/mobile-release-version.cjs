'use strict';
// Read the authored/history policy or an exact private build-time allocation.
// No provider request, native allocation or source write occurs in this reader.
const {packageVersion}=require('./package-release-version.cjs');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const files=require('./package-receipt-files.cjs');
const versions=new Map();
function identity(root,source){
 if(!/^[a-f0-9]{40}$/.test(source||''))throw Error('Mobile version source unavailable');
 const key=root+'\0'+source;
 let value=versions.get(key);
 if(!value){
  const authoredVersion=packageVersion(root,'mobile-app',source);
  const app=JSON.parse(execFileSync('git',['show',source+':packages/mobile-app/app.json'],{cwd:root,encoding:'utf8',timeout:5000,maxBuffer:1048576,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}}));
  if(app.expo?.version!==authoredVersion||app.expo?.ios?.bundleIdentifier!=='ai.aglit.mobile'||app.expo?.android?.package!=='ai.aglit.mobile')throw Error('Mobile authored version identity differs');
  value={authoredVersion};versions.set(key,value);
  while(versions.size>16)versions.delete(versions.keys().next().value);
 }
 return value;
}
function mobileVersion(root,source,continuous=false){
 const value=identity(root,source);
 if(!continuous)return value.authoredVersion;
 value.continuousVersion??=packageVersion(root,'mobile-app',source,true);
 return value.continuousVersion;
}
function plannedMobileVersion(policy,baseline){
 const {compareVersion}=require('./ios-release-window.cjs');
 compareVersion(policy,policy);
 if(!baseline||compareVersion(policy,baseline)>0)return policy;
 const parts=baseline.split('.').map(Number);while(parts.length<3)parts.push(0);
 for(let i=2;i>=0;i--){if(parts[i]<65535){parts[i]++;return parts.join('.');}parts[i]=0;}
 throw Error('Mobile marketing version space exhausted');
}
function allocationFile(root,source,platform){
 if(!/^[a-f0-9]{40}$/.test(source||'')||!['ios','android'].includes(platform))throw Error('Exact mobile allocation identity required');
 return path.join(root,'.deploy-state/mobile-versions',source,platform+'.json');
}
function readVersionAllocation(root,source,platform){
 const held=files.read(allocationFile(root,source,platform));if(!held)return undefined;
 files.directory(path.join(root,'.deploy-state'));files.directory(path.join(root,'.deploy-state/mobile-versions'),true);files.directory(path.dirname(allocationFile(root,source,platform)),true);
 const value=JSON.parse(held.bytes),keys=['kind','source','platform','continuous','policyVersion','version','baseline','createdAt'];
 if(!value||Object.keys(value).sort().join(',')!==keys.sort().join(',')||value.kind!=='aglit-mobile-version-allocation-v1'||value.source!==source||
   value.platform!==platform||typeof value.continuous!=='boolean'||value.policyVersion!==mobileVersion(root,source,value.continuous)||
   !Number.isSafeInteger(value.createdAt)||value.createdAt<1||value.createdAt>Date.now())throw Error('Mobile version allocation differs');
 const b=value.baseline;
 if(b!==null&&(platform!=='ios'||!b||Object.keys(b).sort().join(',')!=='id,state,version'||! /^[A-Za-z0-9-]{1,100}$/.test(b.id||'')||
   !['READY_FOR_DISTRIBUTION','READY_FOR_SALE','REPLACED_WITH_NEW_VERSION','DEVELOPER_REMOVED_FROM_SALE','REMOVED_FROM_SALE'].includes(b.state)))throw Error('Mobile version baseline differs');
 if(value.version!==plannedMobileVersion(value.policyVersion,b?.version))throw Error('Mobile version allocation policy differs');
 return {value,file:allocationFile(root,source,platform),held};
}
function admittedMobileVersion(root,source,platform){
 const admitted=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
 const packageSource=process.env.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT;
 if(admitted!==undefined&&admitted!==source||packageSource!==undefined&&packageSource!==source)throw Error('Mobile admitted version source differs');
 const allocation=platform&&readVersionAllocation(root,source,platform);
 if(allocation){if(admitted!==undefined&&!allocation.value.continuous)throw Error('Mobile CD allocation policy differs');return allocation.value.version;}
 return mobileVersion(root,source,admitted!==undefined);
}
function assertRecordedVersion(root,source,version,{continuous,platform}={}){
 const allocation=platform&&readVersionAllocation(root,source,platform);
 if(allocation){if(allocation.value.version!==version||continuous!==undefined&&allocation.value.continuous!==continuous)throw Error('Mobile recorded allocation differs');return version;}
 // Retained manual/legacy packages keep their exact authored marketing version.
 // A CD invocation explicitly selects the continuous policy; an observation
 // accepts only these two exact policies, never an arbitrary native version.
 if(continuous===true ? version!==mobileVersion(root,source,true) :
    continuous===false ? version!==mobileVersion(root,source,false) :
    version!==mobileVersion(root,source,false)&&version!==mobileVersion(root,source,true))throw Error('Mobile recorded version differs from its exact source policy');
 return version;
}
module.exports={mobileVersion,admittedMobileVersion,assertRecordedVersion,plannedMobileVersion,allocationFile,readVersionAllocation};
