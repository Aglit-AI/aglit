'use strict';
// Package-owned distribution build/upload. Downloaded Host artifacts are never inputs.
const fs=require('node:fs'),path=require('node:path'),{spawnSync,execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const uploader=require('../../../scripts/deploy/mac-app-store-upload.cjs');
const artifact=require('../../../scripts/deploy/mac-app-store-artifact.cjs');
const schema=require('../schema/mac-app-store-release.schema.json');
const root=path.resolve(__dirname,'../../..');
const need=value=>{if(!value)throw Error('Pinned Mac App Store release inputs or original distribution build unavailable');};
function parseRelease(value){
 const closed=(item,keys)=>need(item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).sort().join(',')===keys.slice().sort().join(','));
 const canonical=file=>need(typeof file==='string'&&file.length<=4096&&path.isAbsolute(file)&&path.resolve(file)===file&&!/[\x00-\x1f\x7f]/.test(file));
 closed(value,schema.required);need(value.kind===schema.properties.kind.const&&typeof value.marketingVersion==='string'&&new RegExp(schema.properties.marketingVersion.pattern).test(value.marketingVersion)&&value.marketingVersion.split('.').every(n=>Number(n)<=65535)&&typeof value.buildNumber==='string'&&new RegExp(schema.properties.buildNumber.pattern).test(value.buildNumber)&&typeof value.installerIdentity==='string'&&new RegExp(schema.properties.installerIdentity.pattern).test(value.installerIdentity));
 closed(value.profile,['path','sha256']);canonical(value.profile.path);need(typeof value.profile.sha256==='string'&&/^[a-f0-9]{64}$/.test(value.profile.sha256));canonical(value.nodeHeaders);
 closed(value.appStoreConnect,['issuerId','keyId','keyPath']);const c=value.appStoreConnect;
 need(typeof c.issuerId==='string'&&/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/.test(c.issuerId)&&typeof c.keyId==='string'&&/^[A-Z0-9]{10}$/.test(c.keyId));canonical(c.keyPath);need(path.basename(c.keyPath)==='AuthKey_'+c.keyId+'.p8');
 return value;
}
function descriptor(pin){
 need(pin&&Object.keys(pin).sort().join(',')==='path,sha256');
 const original=files.read(pin.path);need(original&&original.sha256===pin.sha256);
 return {original,value:parseRelease(JSON.parse(original.bytes))};
}
function requireSigningCredentials(credentials,environment=process.env){
 for(const name of ['AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN_PASSWORD','AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD'])if(!(environment[name]||credentials[name])?.trim())throw Error('Mac App Store signing requires both signing and login keychain credentials in the original private release credential file; no build started');
}
function nativeBuild(work,pin){
 need(process.platform==='darwin'&&process.arch==='arm64'&&path.dirname(work)===path.join(root,'.deploy-state/mac-app-store'));
 const {value}=descriptor(pin),version=value.marketingVersion;
 need(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim()==='');
 const env={...process.env,NODE_ENV:'production',AGLIT_PACKAGE_RELEASE_VERSION:version,AGLIT_MAC_STORE_MODE:'distribution',AGLIT_MAC_STORE_BUILD_NUMBER:value.buildNumber,AGLIT_MAC_STORE_PROFILE:value.profile.path,AGLIT_MAC_STORE_INSTALLER_IDENTITY:value.installerIdentity};
 for(const key of ['AGLIT_MAC_STORE_DEVELOPMENT_GUEST_RESOURCES','AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE','AGLIT_CUSTOMER_SETUP_SOURCE','AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE','CSC_LINK','CSC_KEY_PASSWORD','CSC_IDENTITY_AUTO_DISCOVERY','CSC_NAME','NODE_PATH','NODE_OPTIONS'])delete env[key];
 const runtime=path.join(work,'runtime'),controller=path.join(work,'controller'),output=path.join(work,'distribution'),oauth=path.join(work,'oauth-proxy');
 const log=fs.openSync(path.join(work,'native-build.log'),'wx',0o600);
 try{
 const run=args=>{const result=spawnSync(process.execPath,args,{cwd:root,env,stdio:['ignore',log,log],timeout:30*60*1000,killSignal:'SIGTERM'});need(!result.error&&result.status===0&&!result.signal);};
 run(['scripts/deploy/build-mac-store-runtime.cjs','--output',runtime,'--node-headers',value.nodeHeaders,'--version',version,'--guest-manifest',env.AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST]);
 Object.assign(env,{AGLIT_MAC_STORE_RUNTIME_MANIFEST:path.join(runtime,'runtime-build.json'),AGLIT_CUSTOMER_ENTRY_MANIFEST:path.join(runtime,'customer-host-entry.json'),AGLIT_CUSTOMER_CONTROLLER_BUILD:path.join(controller,'customer-controller-build.json'),AGLIT_CUSTOMER_OUTPUT_DIR:output,AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY:oauth});
 run(['packages/host-app/scripts/build.cjs',controller]);run(['scripts/dev/stage-oauth-proxy.mjs',oauth]);
 const own=createRequire(path.join(root,'packages/host-app/package.json'));
 run([own.resolve('electron-builder/cli.js'),'--publish','never','--projectDir',path.join(root,'packages/host-app'),'--config',path.join(root,'packages/host-app/electron-builder.mac-store.config.cjs'),'--mac','mas','--arm64']);
 }finally{fs.closeSync(log);}
}
async function publishMacAppStore({source,nativeAdmission}){
 need(process.platform==='darwin'&&process.arch==='arm64'&&nativeAdmission?.macAppStore);
 const pin=nativeAdmission.macAppStore,{original,value}=descriptor(pin);
 const profile=require('../../../scripts/deploy/pipeline-operator-config.cjs').readOperatorFile(value.profile.path,{bound:true,optional:false,maximumBytes:1048576});
 need(files.hash(profile)===value.profile.sha256);
 const key=files.read(value.appStoreConnect.keyPath);need(key);
 const parent=path.join(root,'.deploy-state/mac-app-store');await files.privateDirectory(parent,true);
 const work=path.join(parent,value.marketingVersion+'-'+value.buildNumber),recordFile=path.join(work,'build-complete.json');
 await nativeAdmission.verify();
 if(!fs.existsSync(work)){
  requireSigningCredentials(require('../../../scripts/deploy/release-credentials.cjs').loadReleaseCredentials());
  require('../../../scripts/deploy/macos-signing-keychain.cjs').prepareManagedMacSigningKeychain();
  files.exclusiveDirectory(work);
  files.exclusive(path.join(work,'build-intent.json'),JSON.stringify({source,descriptorSha256:original.sha256,createdAt:Date.now()})+'\n');
  const environment=require('./cd-native-inputs.cjs').buildEnvironment(process.env,nativeAdmission);
  const result=spawnSync(process.execPath,[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','mac-app-store-distribution','--wait-ms','60000','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',process.execPath,__filename,'--native-build',work,pin.path,pin.sha256],{cwd:root,env:environment,stdio:'inherit'});
  need(!result.error&&result.status===0&&!result.signal);await nativeAdmission.verify();
  const directory=path.join(work,'distribution/mas-arm64');files.directory(directory);
  const name='Aglit-'+value.marketingVersion+'-arm64.pkg';need(JSON.stringify(fs.readdirSync(directory).filter(file=>file.endsWith('.pkg')))===JSON.stringify([name]));
  const pkg=path.join(directory,name);
  const app=path.join(directory,'Aglit.app');
  artifact.verifyApplication(app,{version:value.marketingVersion,build:value.buildNumber,profile,source});artifact.verifyPackage(pkg,artifact.admitInstallerIdentity(value.installerIdentity));
  const held=await files.holdAssets(path.dirname(pkg),[path.basename(pkg)],4*1024**3);
  try{files.exclusive(recordFile,JSON.stringify({source,descriptorSha256:original.sha256,app,candidate:{appId:uploader.appId,bundleId:uploader.bundleId,version:value.marketingVersion,build:value.buildNumber,sourceCommit:source,file:pkg,sha256:held.assets[0].sha256}})+'\n');held.assertUnchanged();}finally{held.close();}
 }
 const record=files.read(recordFile);need(record);const saved=JSON.parse(record.bytes);
 need(saved&&Object.keys(saved).sort().join(',')==='app,candidate,descriptorSha256,source'&&saved.source===source&&saved.descriptorSha256===original.sha256&&saved.candidate?.version===value.marketingVersion&&saved.candidate.build===value.buildNumber&&saved.candidate.sourceCommit===source&&saved.candidate.file===path.join(work,'distribution/mas-arm64','Aglit-'+value.marketingVersion+'-arm64.pkg')&&saved.app===path.join(work,'distribution/mas-arm64/Aglit.app'));
 const held=await files.holdAssets(path.dirname(saved.candidate.file),[path.basename(saved.candidate.file)],4*1024**3);
 try{
 need(held.assets[0].sha256===saved.candidate.sha256);
 const verify=async()=>{held.assertUnchanged();files.unchanged(pin.path,original);files.unchanged(recordFile,record);files.unchanged(value.appStoreConnect.keyPath,key);await nativeAdmission.verify();need(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()===source&&execFileSync('git',['status','--porcelain','--untracked-files=no'],{cwd:root,encoding:'utf8'}).trim()==='');artifact.verifyApplication(saved.app,{version:value.marketingVersion,build:value.buildNumber,profile,source});artifact.verifyPackage(saved.candidate.file,artifact.admitInstallerIdentity(value.installerIdentity));};
 const request=require('../../../scripts/deploy/pipeline-mobile-stores.cjs').createAppleApiClient({...value.appStoreConnect,privateKey:key.bytes});
 const result=await uploader.upload({candidate:saved.candidate,directory:work,verify,request,command:validate=>uploader.runAltool(saved.candidate,value.appStoreConnect,validate),onObservation:value=>console.log(JSON.stringify(value))});
 console.log(JSON.stringify({store:'mac-app-store',version:value.marketingVersion,build:value.buildNumber,...result,submittedForReview:false,released:false}));
 }finally{held.close();}
}
if(require.main===module){
 try{const args=process.argv.slice(2);need(args.length===4&&args[0]==='--native-build'&&/^[a-f0-9]{64}$/.test(args[3]));nativeBuild(args[1],{path:args[2],sha256:args[3]});}
 catch{console.error('Mac App Store distribution build is unconfirmed; retain the original private output.');process.exitCode=1;}
}
module.exports={parseRelease,requireSigningCredentials,publishMacAppStore};
