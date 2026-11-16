const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {createLifecycle}=require('./mobile-preparation-lifecycle.cjs');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function save(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});}
function fixture(t,guards={}){
 const pipeline=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'android-recovery-'))),home=path.join(pipeline,'home');fs.mkdirSync(home);
 const previous=process.env.HOME;process.env.HOME=home;t.after(()=>{process.env.HOME=previous;fs.rmSync(pipeline,{recursive:true,force:true});});
 const run=crypto.randomUUID(),attempt=crypto.randomUUID(),receiptId=crypto.randomUUID(),output=path.join(pipeline,'mobile-staging-android',`pipeline-${run}-${attempt}`);fs.mkdirSync(path.dirname(output));
 const record=path.join(pipeline,'cache/mobile-preparations/staging-android',sha(output)+'.json');
 execFileSync(process.execPath,['-e',`
 const fs=require('fs'),path=require('path'),[pipelineRoot,output]=process.argv.slice(1);
 const life=require(${JSON.stringify(require.resolve('./mobile-preparation-lifecycle.cjs'))}).createLifecycle({pipelineRoot});
 life.withPreparation(output,'staging-android',async()=>{
  fs.mkdirSync(path.join(output,'source/node_modules'),{recursive:true});
  fs.writeFileSync(path.join(output,'source/app.js'),'frozen source');
  fs.writeFileSync(path.join(output,'source/node_modules/dependency.js'),'disposable');
  fs.writeFileSync(path.join(output,'staging.env'),'NODE_ENV="production"\\n',{mode:0o600});
  fs.writeFileSync(path.join(output,'staging-client.json'),JSON.stringify({kind:'aglit-isolated-staging-client-v1',platform:'android',bundleId:'ai.aglit.mobile.staging',javascriptSource:'frozen-commit',sourceCommit:'a'.repeat(40),build:'94825709'}),{mode:0o600});
 });`,pipeline,output],{env:{...process.env,HOME:home}});
 const saved=JSON.parse(fs.readFileSync(record));assert.equal(saved.status,'prepared');assert.ok(saved.generatedSource.environmentSha256);
 const device=path.join(home,'Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)/pipelines'),directory=path.join(device,'external/commands',receiptId,attempt),external=path.join(device,'external/receipts',receiptId+'.json'),launch=path.join(directory,'launch.json'),native=path.join(directory,'receipt.json');
 const source=path.join(pipeline,'mobile-app','external-'+'b'.repeat(32),'branches/android/builds/darwin-arm64-node127/reusable-v1/source'),token='fixture';
 save(external,{id:receiptId,runId:run,sourceCommit:'a'.repeat(40),nodeKey:'android/build',command:'build:apps:android',attemptDirectory:directory,status:'failed',executionStarted:true,closureConfirmed:true,exitCode:1,token});
 save(launch,{runId:run,sourceCommit:'a'.repeat(40),script:'build:apps:android',stateDirectory:device,receiptPath:native,logPath:path.join(directory,'log.json'),buildDirectory:source,cwd:path.join(source,'packages/mobile-app'),token});
 save(native,{token,status:'failed',closureConfirmed:true,exitCode:1,supervisorPid:saved.ownerPid,supervisorIdentity:{pid:saved.ownerPid}});
 const apk=path.join(output,'Aglit-staging-94825709-arm64.apk');fs.writeFileSync(apk,'retained APK fixture');const completed=path.join(output,'android-build-completed.json');save(completed,{artifact:apk,artifactSha256:sha(fs.readFileSync(apk))});
 fs.mkdirSync(path.join(output,'source/packages/mobile-app/android/app/.cxx'),{recursive:true});fs.writeFileSync(path.join(output,'source/packages/mobile-app/android/app/.cxx/object.o'),'generated native object');
 return {life:createLifecycle({pipelineRoot:pipeline,nativeInventory:()=>true,isPinned:()=>false,...guards}),output,record,external,launch,native,apk,completed};
}
function change(file,patch){save(file,{...JSON.parse(fs.readFileSync(file)),...patch});}
test('closed interrupted Android consumer sheds only source and retains APK and build receipt',{skip:process.platform!=='darwin'},t=>{
 const f=fixture(t),apk=fs.readFileSync(f.apk),receipt=fs.readFileSync(f.completed);f.life.retire('staging-android');
 assert.equal(fs.existsSync(path.join(f.output,'source')),false);assert.deepEqual(fs.readFileSync(f.apk),apk);assert.deepEqual(fs.readFileSync(f.completed),receipt);
 assert.equal(JSON.parse(fs.readFileSync(f.record)).status,'consumer-trimmed');assert.deepEqual(f.life.retire('staging-android'),[]);
});
const cases=[
 ['live native consumer',{nativeInventory:()=>false},()=>{}],['selected output',{isPinned:()=>true},()=>{}],
 ['authored source edit',{},f=>fs.writeFileSync(path.join(f.output,'source/app.js'),'authored edit')],
 ['unexpected source addition',{},f=>fs.writeFileSync(path.join(f.output,'source/keep.txt'),'authored addition')],
 ['changed environment',{},f=>fs.writeFileSync(path.join(f.output,'staging.env'),'changed')],
 ['unconfirmed native closure',{},f=>change(f.native,{closureConfirmed:false})],
 ['live preparation owner',{},f=>change(f.record,{ownerPid:process.pid})],
 ['different source revision',{},f=>change(f.launch,{sourceCommit:'c'.repeat(40)})],
 ['unknown script',{},f=>change(f.external,{command:'unrecognized-build'})],
 ['legacy unsealed preparation',{},f=>change(f.record,{status:'preparing',snapshot:null,generatedSource:undefined})],
];
for(const [label,guards,alter]of cases)test('Android recovery preserves '+label,{skip:process.platform!=='darwin'},t=>{const f=fixture(t,guards);alter(f);f.life.retire('staging-android');assert.ok(fs.existsSync(path.join(f.output,'source')));assert.ok(fs.existsSync(f.apk));});
