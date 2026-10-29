'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {packageCdAndroidCache,retireGradleCache,generationEvidence}=require('./pipeline-gradle-cache-retention.cjs');
function fixture(){
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'package-android-gradle-')));
 const source=path.join(home,'Projects/aglit-cd/mobile-android'),stateDirectory=path.join(home,'.aglit-ai/package-cd/state'),gradle=path.join(source,'.gradle-local');
 for(const directory of [gradle,stateDirectory])fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const file=path.join(home,'.aglit-ai/package-cd/config.json');
 const config={report:{key:'package-cd:agle'},stateDirectory,targets:[{id:'mobile-android',package:'packages/mobile-app',directory:source}]};
 const write=()=>fs.writeFileSync(file,JSON.stringify(config)+'\n',{mode:0o600});
 write();return {home,source,stateDirectory,gradle,file,config,write,env:{GRADLE_USER_HOME:gradle},close(){fs.rmSync(home,{recursive:true,force:true});}};
}
test('registered package cache is bound to exact private configuration bytes',()=>{
 const f=fixture();try{
  const scope=packageCdAndroidCache(f.home,f.env);
  assert.equal(scope.root,path.join(f.gradle,'caches'));assert.equal(scope.stateDirectory,f.stateDirectory);
  assert.match(scope.configurationSha256,/^[a-f0-9]{64}$/);scope.verify();
  f.config.targets[0].directory+='/replacement';f.write();
  assert.throws(()=>scope.verify(),/changed/i);
 }finally{f.close();}
});
test('environment, missing registration and duplicate registration cannot select a cache',()=>{
 const f=fixture();try{
  assert.throws(()=>packageCdAndroidCache(f.home,{GRADLE_USER_HOME:path.join(f.home,'.gradle')}),/registered Android Gradle home/);
  f.config.targets.push({...f.config.targets[0]});f.write();
  assert.throws(()=>packageCdAndroidCache(f.home,f.env),/registration/);
  f.config.targets=[];f.write();
  assert.throws(()=>packageCdAndroidCache(f.home,f.env),/registration/);
 }finally{f.close();}
});
test('symlinked Gradle home and nonprivate configuration remain protected',()=>{
 const f=fixture();try{
  fs.chmodSync(f.file,0o644);assert.throws(()=>packageCdAndroidCache(f.home,f.env));
  fs.chmodSync(f.file,0o600);
  const other=path.join(f.home,'other');fs.mkdirSync(other,{mode:0o700});
  fs.rmdirSync(f.gradle);fs.symlinkSync(other,f.gradle);
  assert.throws(()=>packageCdAndroidCache(f.home,f.env),/directory required/);
 }finally{f.close();}
});
test('unknown cleanup scope is rejected before native work',async()=>{
 await assert.rejects(retireGradleCache({packageCdAndroid:'yes'}),/Explicit Gradle cache scope/);
});
function cachePlan(f){
 const root=path.join(f.gradle,'caches');fs.mkdirSync(root,{recursive:true,mode:0o700});
 const tag=path.join(root,'CACHEDIR.TAG');if(!fs.existsSync(tag))fs.writeFileSync(tag,'Signature: 8a477f597d28d172789f06886806bc55\n',{mode:0o600});
 const target=path.join(root,'8.14.3');if(!fs.existsSync(target))fs.mkdirSync(target,{mode:0o700});
 const native=file=>{const s=fs.statSync(file,{bigint:true});return {path:file,dev:String(s.dev),ino:String(s.ino),mtimeNs:String(s.mtimeNs),ctimeNs:String(s.ctimeNs)};};
 return {version:1,kind:'aglit-regenerable-gradle-cache-v1',root:native(root),cacheTag:{...native(tag),size:String(fs.statSync(tag).size),sha256:require('crypto').createHash('sha256').update(fs.readFileSync(tag)).digest('hex')},targets:[native(target),{path:path.join(root,'build-cache-1'),absent:true}],packageCdConfigurationSha256:'a'.repeat(64)};
}
function savePlan(folder,plan,state){
 fs.mkdirSync(folder,{recursive:true,mode:0o700});
 fs.writeFileSync(path.join(folder,'plan.json'),JSON.stringify(plan)+'\n',{mode:0o600});
 if(state)fs.writeFileSync(path.join(folder,'intent.json'),JSON.stringify({version:1,state,plan})+'\n',{mode:0o600});
}
test('a newly generated native cache gets a fresh plan without modifying completed evidence',()=>{
 const f=fixture();try{
  const base=path.join(f.stateDirectory,'retention'),old=cachePlan(f);savePlan(base,old,'completed');
  const before=fs.readFileSync(path.join(base,'intent.json'));
  assert.throws(()=>generationEvidence(base,old),/cannot be replayed/);
  fs.renameSync(old.targets[0].path,old.targets[0].path+'-legacy-test');
  const firstPlan=cachePlan(f),first=generationEvidence(base,firstPlan);savePlan(first,firstPlan,'completed');
  const firstIntent=fs.readFileSync(path.join(first,'intent.json'));
  // A held old directory reserves its inode while a different native cache is created.
  fs.renameSync(firstPlan.targets[0].path,firstPlan.targets[0].path+'-retained-test');
  const next=cachePlan(f),second=generationEvidence(base,next);assert.notEqual(second,first);
  savePlan(second,next);
  assert.deepEqual(fs.readFileSync(path.join(base,'intent.json')),before);
  assert.deepEqual(fs.readFileSync(path.join(first,'intent.json')),firstIntent);
  assert.equal(generationEvidence(base,next),second);
  assert.equal(generationEvidence(base,next,{create:false}),second);
  const count=fs.readdirSync(path.join(base,'generations')).length;
  fs.renameSync(next.targets[0].path,next.targets[0].path+'-changed-test');
  const changed=cachePlan(f);assert.throws(()=>generationEvidence(base,changed,{create:false}),/reviewed Gradle cache generation changed/);
  assert.equal(fs.readdirSync(path.join(base,'generations')).length,count);
 }finally{f.close();}
});
test('unresolved, altered and unknown generation evidence cannot admit a later cache',()=>{
 const f=fixture();try{
  const base=path.join(f.stateDirectory,'retention'),plan=cachePlan(f);savePlan(base,plan,'retiring');
  assert.throws(()=>generationEvidence(base,plan),/Unresolved/);
  savePlan(base,plan,'completed');fs.renameSync(plan.targets[0].path,plan.targets[0].path+'-legacy-test');
  const next=cachePlan(f),selected=generationEvidence(base,next);savePlan(selected,next,'retiring');
  assert.throws(()=>generationEvidence(base,next),/Unresolved/);
  savePlan(selected,next,'completed');
  const changed={...next,packageCdConfigurationSha256:'b'.repeat(64)};savePlan(selected,changed,'completed');
  assert.throws(()=>generationEvidence(base,next),/generation differs/);
  savePlan(selected,next);fs.unlinkSync(path.join(selected,'intent.json'));fs.mkdirSync(path.join(base,'generations','unknown'),{mode:0o700});
  assert.throws(()=>generationEvidence(base,next),/Unknown cache generation/);
 }finally{f.close();}
});
