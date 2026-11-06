'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateOriginal}=require('./recover-android-package-staging.cjs');
const root='/Users/release/frozen',home='/Users/release',source='a'.repeat(40),version='1.4.123';
function original(){return {version:2,action:'build',platform:'android',state:'build-attention',sourceRoot:root,source,marketingVersion:version,outputDirectory:home+'/.aglit-ai/pipelines/release-artifacts/android/current',artifact:home+'/.aglit-ai/pipelines/release-artifacts/android/current/app-release.aab',stateFile:root+'/.deploy-state/mobile-app-android-package.json',previousReceiptSha256:null,selectedReceiptPublished:false,owner:{pid:100,platform:'darwin'},bundleNativeOwner:{uid:501,pid:100},ownedNativeCommandGroupsClosed:true,nativeChildren:[{pid:101,isolatedProcessGroup:true,exitCode:0,groupAbsent:true,startedAt:'2026-01-01T00:00:01Z',exitedAt:'2026-01-01T00:01:00Z'}],createdAt:'2026-01-01T00:00:00Z',finishedAt:'2026-01-01T00:01:01Z'};}
const context={root,home,source,version,uid:501};
test('permits finalization only after a successful closed native child',()=>assert.equal(validateOriginal(original(),context).state,'build-attention'));
for(const [name,mutate] of [
 ['native compile failed',o=>o.nativeChildren[0].exitCode=1],
 ['native command still pending',o=>delete o.nativeChildren[0].exitedAt],
 ['native group not closed',o=>o.nativeChildren[0].groupAbsent=false],
 ['closure not established',o=>o.ownedNativeCommandGroupsClosed=false],
 ['missing native producer',o=>o.nativeChildren=[]],
 ['multiple native producers',o=>o.nativeChildren.push({...o.nativeChildren[0],pid:102})],
 ['other source',o=>o.source='b'.repeat(40)],
 ['other version',o=>o.marketingVersion='1.4.124'],
 ['other device operator',o=>o.bundleNativeOwner.uid=502],
 ['other native owner',o=>o.bundleNativeOwner.pid=999],
 ['published selected receipt',o=>o.selectedReceiptPublished=true],
 ['existing previous receipt',o=>o.previousReceiptSha256='b'.repeat(64)],
 ['publication operation',o=>o.action='production'],
 ['successful operation replay',o=>o.state='built'],
 ['other output directory',o=>o.outputDirectory=home+'/other'],
 ['other receipt path',o=>o.stateFile=root+'/other.json'],
 ['impossible native timing',o=>o.nativeChildren[0].exitedAt='2025-12-31T23:59:00Z'],
]){
 test('refuses '+name,()=>{const o=original();mutate(o);assert.throws(()=>validateOriginal(o,context));});
}

const {copyRetainedBundle}=require('./recover-android-package-staging.cjs');
function mockCopy(code,{exists=false,free=4000000000n}={}){
 const calls=[];const io={constants:{COPYFILE_EXCL:1,COPYFILE_FICLONE_FORCE:4},
 copyFileSync(a,b,flags){calls.push(flags);if(calls.length===1&&code)throw Object.assign(Error(code),{code});},
 lstatSync(){return exists?{}:undefined;},statSync(){return {size:800000000n};},statfsSync(){return {bavail:free,bsize:1n};}};
 return {io,calls};
}
test('uses supported clone without a second copy',()=>{const m=mockCopy();copyRetainedBundle('/a','/b',m.io);assert.deepEqual(m.calls,[5]);});
test('falls back from unsupported clone to exclusive copy with capacity',()=>{const m=mockCopy('ENOSYS');copyRetainedBundle('/a','/b',m.io);assert.deepEqual(m.calls,[5,1]);});
test('never retries a disk exhaustion mutation',()=>{const m=mockCopy('ENOSPC');assert.throws(()=>copyRetainedBundle('/a','/b',m.io),/ENOSPC/);assert.deepEqual(m.calls,[5]);});
test('preserves output left by a failed clone',()=>{const m=mockCopy('ENOSYS',{exists:true});assert.throws(()=>copyRetainedBundle('/a','/b',m.io),/left output/);assert.deepEqual(m.calls,[5]);});
test('refuses fallback without copy headroom',()=>{const m=mockCopy('ENOSYS',{free:1000000000n});assert.throws(()=>copyRetainedBundle('/a','/b',m.io),/Insufficient space/);assert.deepEqual(m.calls,[5]);});
