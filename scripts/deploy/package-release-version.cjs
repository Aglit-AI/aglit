'use strict';
const {execFileSync}=require('node:child_process');
const {frozenToolchainPath}=require('./store-controller-toolchain.cjs');
function continuousVersion(base,count){
 const parts=/^(\d+)\.(\d+)\.(\d+)$/.exec(base||'')?.slice(1).map(Number);
 if(!parts||!Number.isSafeInteger(count)||count<1)throw Error('release-version-history');
 parts[2]+=count;
 if(parts.some(part=>!Number.isSafeInteger(part)||part<0||part>65535))throw Error('release-version-component-exhausted');
 return parts.join('.');
}
function packageVersion(root,packageName,source,continuous=false){
 if(!['desktop-app','host-app','mobile-app','cli','sdk'].includes(packageName)||!/^([a-f0-9]{40})$/.test(source))throw Error('release-version-source');
 const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:60000,maxBuffer:65536,env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}}).trim();
 const owner=packageName==='host-app'?frozenToolchainPath(root,source):'packages/'+packageName;
 const manifest=JSON.parse(git(['show',`${source}:${owner}/package.json`]));
 if(!/^\d+\.\d+\.\d+$/.test(manifest.version))throw Error('release-version-source');
 if(!continuous)return manifest.version;
 if(git(['rev-parse','--is-shallow-repository'])!=='false')throw Error('release-version-history');
 return continuousVersion(manifest.version,Number(git(['rev-list','--count',source])));
}
// Version selection is separate from native build/publication authority.
// An operator Staging build from the pushed master tip uses the same
// continuous version its selection recorded, but only when that selection is
// bound to this exact source as master (selectStagingSource accepts both refs).
function operatorMasterSelection(source){
 const selected=require('./npm-desktop-runtime-release.cjs').stagingSelection(source).value;
 return selected.sourceRef==='refs/heads/master'&&selected.masterAtSelection===source&&selected.sourceCommit===source;
}
function continuousSource(source,environment=process.env){
 if(environment.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source)return true;
 if(environment.AGLIT_STAGING_QUALIFICATION_COMMIT!==source)return false;
 if(environment.AGLIT_STAGING_QUALIFICATION_REF==='refs/heads/dev-swarm')return true;
 if(environment.AGLIT_STAGING_QUALIFICATION_REF!=='refs/heads/master')return false;
 if(!operatorMasterSelection(source))throw Error('release-version-staging-selection');
 return true;
}
module.exports={continuousVersion,packageVersion,continuousSource};
