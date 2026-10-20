'use strict';
// One authored baseline and one immutable Git-history policy. No version bump,
// provider request, native allocation or source write occurs in this reader.
const {packageVersion}=require('./package-release-version.cjs');
const {execFileSync}=require('node:child_process');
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
function admittedMobileVersion(root,source){
 const admitted=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
 if(admitted!==undefined&&admitted!==source)throw Error('Mobile admitted version source differs');
 return mobileVersion(root,source,admitted!==undefined);
}
function assertRecordedVersion(root,source,version,{continuous}={}){
 // Retained manual/legacy packages keep their exact authored marketing version.
 // A CD invocation explicitly selects the continuous policy; an observation
 // accepts only these two exact policies, never an arbitrary native version.
 if(continuous===true ? version!==mobileVersion(root,source,true) :
    continuous===false ? version!==mobileVersion(root,source,false) :
    version!==mobileVersion(root,source,false)&&version!==mobileVersion(root,source,true))throw Error('Mobile recorded version differs from its exact source policy');
 return version;
}
module.exports={mobileVersion,admittedMobileVersion,assertRecordedVersion};
