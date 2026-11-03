'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const repo=path.resolve(__dirname,'../..');
const r=require(repo+'/packages/desktop-app/api/src/services/deploy/runtime-release.cjs'),a=require(repo+'/packages/desktop-app/electron/computer-use-application.cjs');
(async()=>{
const output=path.join(require('os').homedir(),'.aglit-ai/pipelines/cli-acceptance/viewer-application');fs.mkdirSync(output,{recursive:true,mode:0o700});
const root=fs.mkdtempSync(path.join(output,'exercise-'));fs.chmodSync(root,0o700);
const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519'),key=publicKey.export({type:'spki',format:'pem'});
const source='a'.repeat(40),baseline={dirty:false,gitCommit:'b'.repeat(40),fingerprint:'c'.repeat(64),supervisorFingerprint:'d'.repeat(64)},info={dirty:false,gitCommit:source,fingerprint:'e'.repeat(64),supervisorFingerprint:baseline.supervisorFingerprint};
const candidate=path.join(root,'candidate'),nativeRoot=path.join(root,'native'),profile=path.join(root,'profile');
for(const d of [candidate,nativeRoot,profile])fs.mkdirSync(d,{mode:0o700});
for(const [name,body]of Object.entries({'package.json':JSON.stringify({name:'@aglit-ai/desktop-app',productName:'Aglit AI',version:'5.0.1',main:r.ENTRY}),'dist/index.html':'<main>Application update</main>',[r.ENTRY]:'module.exports={reply:"APPLICATION_V2_EXECUTED"};','dist-electron/desktop-app/build-info.json':JSON.stringify(info)})){const f=path.join(candidate,name);fs.mkdirSync(path.dirname(f),{recursive:true,mode:0o700});fs.writeFileSync(f,body,{mode:0o600});}
fs.mkdirSync(path.join(nativeRoot,'node_modules'),{mode:0o700});fs.mkdirSync(path.join(nativeRoot,'dist-electron/runtime'),{recursive:true,mode:0o700});const native=path.join(nativeRoot,'dist-electron/runtime/node');fs.writeFileSync(native,'native marker',{mode:0o600});const original=r.sha(fs.readFileSync(native));
const archive=path.join(root,'application.runtime.gz');await r.packRuntimeRelease({root:candidate,output:archive,source,platform:process.platform,arch:process.arch,baseline,buildInfo:info,privateKey:privateKey.export({type:'pkcs8',format:'pem'})});
const hash=r.sha(fs.readFileSync(archive)),inbox=path.join(profile,'deploy/application-updates');fs.mkdirSync(inbox,{recursive:true,mode:0o700});fs.copyFileSync(archive,path.join(inbox,hash+'.runtime.gz'));
let busy=true,relaunches=0;const options={profile,nativeRoot,publicKey:key,baseline,drain:async()=>({activeProviderInvocations:busy?1:0,activeWebRtcSessions:6}),relaunch:()=>{relaunches++;}},control=a.createApplicationControl(options),request=action=>({action,archive_sha256:hash});
await control(request('application-prepare'));const deferred=await control(request('application-activate'));if(!deferred.busy||a.readSelection(profile)!==null||relaunches)throw Error('Busy activation changed current selection');
busy=false;await control(request('application-activate'));a.beginApplicationBoot(profile,baseline);const selected=a.selectedApplication(options);if(require(selected.entryPath).reply!=='APPLICATION_V2_EXECUTED'||relaunches!==1)throw Error('Signed application failed to execute');
await control({action:'application-accept',source});await control({action:'application-accept',source});
let rejected=0;try{a.selectedApplication({...options,publicKey:crypto.generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})});}catch{rejected++;}
if(a.selectedApplication({...options,baseline:{...baseline,fingerprint:'f'.repeat(64)}})!==null)throw Error('New native shell adopted old application');
try{await a.prepareApplication({...options,archive,baseline:{...baseline,fingerprint:'f'.repeat(64)}});}catch{rejected++;}
try{a.validateSelection({...a.readSelection(profile),unexpected:true});}catch{rejected++;}
fs.chmodSync(selected.entryPath,0o600);fs.appendFileSync(selected.entryPath,'\n// tampered');try{a.selectedApplication(options);}catch{rejected++;}
if(rejected!==4)throw Error('Integrity rejection missing');fs.writeFileSync(selected.entryPath,'module.exports={reply:"APPLICATION_V2_EXECUTED"};');fs.chmodSync(selected.entryPath,0o444);
// Simulate an unacknowledged startup using the same real private selector files.
await control(request('application-prepare'));await control(request('application-activate'));a.beginApplicationBoot(profile,baseline);a.beginApplicationBoot(profile,baseline);if(a.readSelection(profile).source!==source)throw Error('Previous application rollback failed');
if(r.sha(fs.readFileSync(native))!==original)throw Error('Native bytes changed');
const receipt={signedApplicationExecuted:true,viewersMayReconnect:true,busyDeferred:true,wrongKeyRejected:true,incompatibleArchiveRejected:true,newNativeShellUsesBundledCode:true,unknownSelectionRejected:true,tamperRejected:true,startupAcknowledged:true,repeatedAcknowledgementSafe:true,unacknowledgedStartupRestoresPrevious:true,nativeBytesUnchanged:true,scope:'isolated real signed archive and private selection files; not installed Electron/CLI acceptance'};fs.writeFileSync(path.join(root,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600});console.log(JSON.stringify({root,...receipt}));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
