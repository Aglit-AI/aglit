'use strict';
// Allocate only during an admitted build. Upload, review and the native child
// read the same immutable release selection; the private operator file stays put.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const need=value=>{if(!value)throw Error('Original source-bound Mac Store allocation required');};
function sourceIdentity(root){
 const source=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT??process.env.AGLIT_PIPELINE_SOURCE_COMMIT;
 if(source===undefined)return null;
 need(/^[a-f0-9]{40}$/.test(source));
 const head=execFileSync('git',['--no-optional-locks','-C',root,'rev-parse','HEAD'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}}).trim();
 need(head===source);return source;
}
const allocationFile=(root,source)=>path.join(root,'.deploy-state/mac-store-releases',source+'.json');
const claimFile=(root,version,build)=>path.join(root,'.deploy-state/mac-store-build-numbers',version,build+'.json');
function readSaved(root,base){
 const source=sourceIdentity(root);if(!source)return null;
 const file=allocationFile(root,source),original=files.read(file);if(!original)return null;
 files.directory(path.dirname(file),true);
 const saved=JSON.parse(original.bytes);
 need(saved&&Object.keys(saved).sort().join(',')==='baseSha256,kind,nativeBuildInputSha256,release,source'&&saved.kind==='aglit-mac-store-release-allocation-v1'&&saved.source===source&&saved.baseSha256===base.original.sha256&&/^[a-f0-9]{64}$/.test(saved.nativeBuildInputSha256||''));
 const value=require('./mac-store-release-inputs.cjs').parseRelease(saved.release);
 // Allocation may select a new build number, never different signing inputs,
 // credentials, marketing version, installer identity or Node headers.
 need(JSON.stringify({...value,buildNumber:base.value.buildNumber})===JSON.stringify(base.value));
 const claim=files.read(claimFile(root,value.marketingVersion,value.buildNumber));
 files.directory(path.dirname(claimFile(root,value.marketingVersion,value.buildNumber)),true);
 need(claim&&claim.bytes.equals(Buffer.from(JSON.stringify({source,baseSha256:saved.baseSha256,nativeBuildInputSha256:saved.nativeBuildInputSha256,buildNumber:value.buildNumber})+'\n')));
 files.unchanged(base.pin.path,base.original);
 return {pin:{path:file,sha256:original.sha256},original,value,nativeBuildInputSha256:saved.nativeBuildInputSha256};
}
async function allocate(root,source,nativeAdmission){
 need(sourceIdentity(root)===source&&/^[a-f0-9]{64}$/.test(nativeAdmission?.identity||''));
 const base=require('./mac-store-release-inputs.cjs').readMacStoreRelease(root,{baseOnly:true});
 const previous=readSaved(root,base);
 if(previous){need(previous.nativeBuildInputSha256===nativeAdmission.identity);await nativeAdmission.verify();return;}
 await nativeAdmission.verify();
 const key=files.read(base.value.appStoreConnect.keyPath);need(key);
 const api=require('../../../scripts/deploy/pipeline-mobile-stores.cjs').createAppleApiClient({...base.value.appStoreConnect,privateKey:key.bytes});
 const store=require('../../../scripts/deploy/mac-app-store-upload.cjs');
 const app=(await api('/v1/apps/'+store.appId)).data;
 need(app?.id===store.appId&&app.type==='apps'&&app.attributes?.bundleId===store.bundleId);
 const major=value=>{const match=/^([1-9][0-9]{0,3})(?:\.[0-9]{1,2}){0,2}$/.exec(String(value));need(match);return Number(match[1]);};
 let maximum=major(base.value.buildNumber);
 let next='/v1/builds?'+new URLSearchParams({'filter[app]':store.appId,'filter[preReleaseVersion.platform]':'MAC_OS','filter[preReleaseVersion.version]':base.value.marketingVersion,'fields[builds]':'version',sort:'-uploadedDate',limit:'200'});
 for(let page=0;next;page++){
  need(page<100);
  const url=new URL(next,'https://api.appstoreconnect.apple.com');
  need(url.origin==='https://api.appstoreconnect.apple.com'&&url.pathname==='/v1/builds'&&!url.username&&!url.password&&!url.hash&&url.searchParams.get('filter[app]')===store.appId&&url.searchParams.get('filter[preReleaseVersion.platform]')==='MAC_OS'&&url.searchParams.get('filter[preReleaseVersion.version]')===base.value.marketingVersion);
  const result=await api(url.href);need(Array.isArray(result?.data)&&result.data.length<=200);
  for(const build of result.data){need(build?.type==='builds');maximum=Math.max(maximum,major(build.attributes?.version));}
  next=result.links?.next??null;need(next===null||typeof next==='string');
 }
 const state=path.join(root,'.deploy-state'),numbers=path.dirname(claimFile(root,base.value.marketingVersion,'1'));
 for(const directory of [state,path.join(state,'mac-store-releases'),path.dirname(numbers),numbers])await files.privateDirectory(directory);
 // Retained failed/native outputs and unpublished claims also occupy numbers.
 for(const directory of [path.join(state,'mac-app-store'),numbers]){
  let names;try{names=fs.readdirSync(directory);}catch(error){if(error.code==='ENOENT')continue;throw error;}
  files.directory(directory,true);need(names.length<=10000);
  for(const name of names){
   const value=directory===numbers?name.replace(/\.json$/,''):name.startsWith(base.value.marketingVersion+'-')?name.slice(base.value.marketingVersion.length+1):'';
   if(/^[1-9][0-9]{0,3}$/.test(value))maximum=Math.max(maximum,Number(value));
  }
 }
 files.unchanged(base.pin.path,base.original);files.unchanged(base.value.appStoreConnect.keyPath,key);await nativeAdmission.verify();need(sourceIdentity(root)===source);
 let buildNumber;
 for(let number=maximum+1;number<=9999;number++){
  const claim={source,baseSha256:base.original.sha256,nativeBuildInputSha256:nativeAdmission.identity,buildNumber:String(number)};
  try{files.exclusive(claimFile(root,base.value.marketingVersion,String(number)),JSON.stringify(claim)+'\n');buildNumber=String(number);break;}
  catch(error){if(error.code!=='EEXIST')throw error;}
 }
 need(buildNumber);
 const saved={kind:'aglit-mac-store-release-allocation-v1',source,baseSha256:base.original.sha256,nativeBuildInputSha256:nativeAdmission.identity,release:{...base.value,buildNumber}};
 files.unchanged(base.pin.path,base.original);await nativeAdmission.verify();need(sourceIdentity(root)===source);
 try{files.exclusive(allocationFile(root,source),JSON.stringify(saved)+'\n');}catch(error){if(error.code!=='EEXIST')throw error;}
 const selected=readSaved(root,base);need(selected&&selected.nativeBuildInputSha256===nativeAdmission.identity);
 console.log('Reserved Mac App Store '+selected.value.marketingVersion+' build '+selected.value.buildNumber+' for '+source);
}
module.exports={sourceIdentity,readSaved,allocate};
