const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {applyDevUserDataIsolation}=require('./dev-user-data');

test('development rejects both production profiles, descendants and filesystem aliases',()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-dev-isolation-'));
 try {
  const base=path.join(home,'Library','Application Support');
  for(const name of ['Aglit AI','Aglit Computer Use']){
   const production=path.join(base,name);fs.mkdirSync(production,{recursive:true});
   for(const candidate of [production,path.join(production,'profile')]){
    for(const key of ['AGLIT_DEV_USER_DATA_PATH','AGLIT_DEV_ELECTRON_USER_DATA_PATH']){
     assert.throws(()=>applyDevUserDataIsolation({NODE_ENV:'development',[key]:candidate},{homeDir:home,platform:'darwin'}),{code:'AGLIT_DEV_PROFILE_DENIED'});
    }
   }
   const alias=path.join(home,name+' alias');fs.symlinkSync(production,alias);
   assert.throws(()=>applyDevUserDataIsolation({NODE_ENV:'development',AGLIT_DEV_USER_DATA_PATH:path.join(alias,'new-profile')},{homeDir:home,platform:'darwin'}),{code:'AGLIT_DEV_PROFILE_DENIED'});
  }
  const env={NODE_ENV:'development',AGLIT_APP_SCHEME:'aglit-ai',AGLIT_SDK_IPC_DIR:'/production/ipc',AGLIT_SDK_IPC_CONFIG_PATH:'/production/sdk-ipc.json',AGLIT_PRODUCTION_RUNTIME_RELEASE:'1',AGLIT_RUNTIME_CHANNEL:'prod',AGLIT_USER_DATA_PATH:path.join(base,'Aglit Computer Use','profile')};
  const result=applyDevUserDataIsolation(env,{homeDir:home,platform:'darwin'});
  assert.equal(result.userDataPath,path.join(base,'Aglit AI (Dev)'));
  assert.equal(env.AGLIT_APP_SCHEME,'aglit-ai-dev');
  assert.equal(env.SERVER_PORT,'55217');
  assert.equal(env.AGLIT_SDK_IPC_DIR,path.join(result.userDataPath,'ipc'));
  assert.equal(env.AGLIT_SDK_IPC_CONFIG_PATH,path.join(result.userDataPath,'ipc','sdk-ipc.json'));
  assert.equal(env.AGLIT_PRODUCTION_RUNTIME_RELEASE,undefined);
  assert.equal(env.AGLIT_RUNTIME_CHANNEL,'dev');
  assert.throws(()=>applyDevUserDataIsolation({NODE_ENV:'development',AGLIT_DEV_APP_SCHEME:'aglit-ai'},{homeDir:home,platform:'darwin'}),/own application URL scheme/);
 } finally {fs.rmSync(home,{recursive:true,force:true});}
});
