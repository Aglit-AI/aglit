'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {packageCdAndroidCache,retireGradleCache}=require('./pipeline-gradle-cache-retention.cjs');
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