#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const sourceRoot=path.resolve(__dirname,'../..');
const identity=require('../../packages/desktop-app/shared/desktop-environment.cjs').descriptor('dev');
const reviewed=require('../../packages/desktop-app/scripts/customer-dev-electron-v43.4.1-darwin-arm64.json');
const {verifyElectronVendor}=require('../../packages/desktop-app/scripts/utils/electron-vendor-inventory.cjs');
const {sha,privateDirectory}=require('./computer-use-native-selection.cjs');
function containerPath(root=sourceRoot){return path.join(root,'packages/desktop-app/.cache/source-computer-use/dev/darwin-arm64',identity.productName+'.app');}
// Same usage strings as the packaged Desktop build. Without NSLocalNetworkUsageDescription macOS never
// prompts and silently denies local-network sockets (EHOSTUNREACH), which blocks guest VM SSH in Dev.
const usageDescriptions=Object.freeze({NSLocalNetworkUsageDescription:require('../../packages/desktop-app/package.json').build.mac.extendInfo.NSLocalNetworkUsageDescription});
function readInfo(app){return JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',path.join(app,'Contents/Info.plist')],{encoding:'utf8',timeout:10000}));}
function missingUsageDescriptions(app){const info=readInfo(app);return Object.entries(usageDescriptions).filter(([key,value])=>info[key]!==value);}
function writeUsageDescriptions(app){for(const [key,value]of Object.entries(usageDescriptions))cp.execFileSync('/usr/bin/plutil',['-replace',key,'-string',value,path.join(app,'Contents/Info.plist')],{stdio:'pipe',timeout:10000});}
const requirement='=identifier "'+identity.appId+'" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"';
function verifyContainer(app=containerPath()){
 if(process.platform!=='darwin'||process.arch!=='arm64'||app!==containerPath()||fs.realpathSync(app)!==app)throw Error('Fixed original-host Dev arm64 container required');
 const info=JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',path.join(app,'Contents/Info.plist')],{encoding:'utf8',timeout:10000}));
 if(info.CFBundleIdentifier!==identity.appId||info.CFBundleName!==identity.productName||info.CFBundleDisplayName!==identity.productName||info.CFBundleExecutable!=='Electron')throw Error('Exact source Dev container identity required');
 for(const suffix of ['', ' (GPU)', ' (Plugin)', ' (Renderer)']){
  const name=identity.productName+' Helper'+suffix;
  const file=path.join(app,'Contents/Frameworks',name+'.app/Contents/Info.plist');
  const helper=JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8',timeout:10000}));
  if(helper.CFBundleName!==name||helper.CFBundleExecutable!==name||helper.CFBundleIdentifier!==identity.appId+'.helper'+(suffix?'.'+suffix.slice(2,-1):''))throw Error('Exact source Dev helper closure required');
 }
 const resources=path.join(app,'Contents/Resources');
 if(fs.existsSync(path.join(resources,'app'))||fs.existsSync(path.join(resources,'app.asar'))||!fs.lstatSync(path.join(resources,'default_app.asar')).isFile())throw Error('Electron defaultApp source startup required');
 cp.execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','--all-architectures','-R',requirement,app],{stdio:'pipe',timeout:30000});
 const details=cp.spawnSync('/usr/bin/codesign',['-d','-r-','--verbose=2',app],{encoding:'utf8',timeout:30000});
 if(details.status!==0||/cdhash H"/.test(details.stdout+details.stderr)||!details.stderr.includes('TeamIdentifier=JXF6MR68Q8'))throw Error('Stable company Dev designated requirement required');
 const executable=path.join(app,'Contents/MacOS/Electron');
 return {appPath:app,executable,sha256:sha(fs.readFileSync(executable)),environment:'dev',appId:identity.appId,productName:identity.productName,signature:details.stdout+details.stderr};
}
function assertNotInUse(app){
 const processes=cp.execFileSync('/bin/ps',['-ww','-axo','args='],{encoding:'utf8',timeout:5000,maxBuffer:4*1024**2});
 if(processes.split('\n').some(row=>row.includes(app+'/')))throw Error('Existing source container remains in use');
}
async function signContainer(app){
 const signing=require('../deploy/macos-signing-keychain.cjs');
 signing.prepareManagedMacSigningKeychain();
 const protectedEnv=signing.signingEnvironment(process.env.AGLIT_MAC_SIGNING_CONTEXT,{protectedCodesign:true});
 const previous={};for(const [key,value]of Object.entries(protectedEnv)){previous[key]={present:Object.hasOwn(process.env,key),value:process.env[key]};process.env[key]=value;}
 try{
  const entitlements=path.join(sourceRoot,'packages/desktop-app/entitlements.mac.plist'),inherit=path.join(sourceRoot,'packages/desktop-app/entitlements.mac.inherit.plist');
  await require('../../packages/desktop-app/scripts/sign-mac.js')({app,platform:'darwin',type:'distribution',identity:protectedEnv.CSC_NAME,keychain:protectedEnv.CSC_KEYCHAIN,preAutoEntitlements:false,preEmbedProvisioningProfile:false,hardenedRuntime:true,entitlements,entitlementsInherit:inherit,optionsForFile:file=>({entitlements:file===app?entitlements:inherit,hardenedRuntime:true,additionalArguments:[]})});
 }finally{for(const [key,old]of Object.entries(previous)){if(old.present)process.env[key]=old.value;else delete process.env[key];}}
}
async function refreshSignedContainerIcon(){
 if(process.env.AGLIT_MANAGED_DEVICE==='1'||process.env.AGLIT_LOCAL_GUEST==='1'||process.env.SKIP_CODE_SIGNING||process.env.CSC_NAME==='-')throw Error('Original-host company signed Dev container required');
 const app=containerPath();verifyContainer(app);assertNotInUse(app);
 const icon=path.join(sourceRoot,'assets/icons/icon-dev.icns'),target=path.join(app,'Contents/Resources/icon.icns');
 const missing=missingUsageDescriptions(app);
 if(sha(fs.readFileSync(icon))===sha(fs.readFileSync(target))&&!missing.length)return verifyContainer(app);
 if(missing.length)console.error('[dev-container] adding usage descriptions: '+missing.map(([key])=>key).join(', '));
 const lock=path.join(path.dirname(app),'.producer.lock'),backup=app+'.icon-backup-'+process.pid;fs.mkdirSync(lock,{mode:0o700});
 try{
  assertNotInUse(app);cp.execFileSync('/bin/cp',['-cR',app,backup],{stdio:'pipe',timeout:120000});
  try{fs.copyFileSync(icon,target);writeUsageDescriptions(app);await signContainer(app);return verifyContainer(app);}
  catch(error){assertNotInUse(app);const failed=app+'.icon-failed-'+process.pid;fs.renameSync(app,failed);fs.renameSync(backup,app);fs.rmSync(failed,{recursive:true,force:true});throw error;}
 }finally{fs.rmSync(backup,{recursive:true,force:true});fs.rmdirSync(lock);}
}
async function prepareSignedContainer(){
 if(process.platform!=='darwin'||process.arch!=='arm64'||process.env.AGLIT_MANAGED_DEVICE==='1'||process.env.AGLIT_LOCAL_GUEST==='1'||process.env.SKIP_CODE_SIGNING||process.env.CSC_NAME==='-')throw Error('Original-host company signed Dev container required');
 const electronPackage=require.resolve('electron/package.json',{paths:[sourceRoot]});
 if(JSON.parse(fs.readFileSync(electronPackage)).version!==reviewed.version)throw Error('Reviewed installed Electron version required');
 const original=path.join(path.dirname(electronPackage),'dist/Electron.app');
 verifyElectronVendor(original,reviewed);
 const app=containerPath(),parent=path.dirname(app);fs.mkdirSync(parent,{recursive:true,mode:0o700});privateDirectory(parent);assertNotInUse(app);
 const allocation=path.join(parent,'.producer.lock');fs.mkdirSync(allocation,{mode:0o700});
 try{
  assertNotInUse(app);
  if(fs.existsSync(app))throw Error('Existing Dev container preserved; explicit offline replacement must be reviewed');
  cp.execFileSync('/bin/cp',['-cR',original,app],{stdio:'pipe',timeout:120000});verifyElectronVendor(app,reviewed);
  const info=path.join(app,'Contents/Info.plist');
  for(const [key,value] of Object.entries({CFBundleIdentifier:identity.appId,CFBundleName:identity.productName,CFBundleDisplayName:identity.productName}))cp.execFileSync('/usr/bin/plutil',['-replace',key,'-string',value,info],{stdio:'pipe',timeout:10000});
  // Electron resolves helper app names from the outer raw CFBundleName.
  for(const suffix of ['', ' (GPU)', ' (Plugin)', ' (Renderer)']){
   const oldName='Electron Helper'+suffix,newName=identity.productName+' Helper'+suffix;
   const helper=path.join(app,'Contents/Frameworks',newName+'.app');
   fs.renameSync(path.join(app,'Contents/Frameworks',oldName+'.app'),helper);
   fs.renameSync(path.join(helper,'Contents/MacOS',oldName),path.join(helper,'Contents/MacOS',newName));
   const values={CFBundleName:newName,CFBundleDisplayName:newName,CFBundleExecutable:newName,CFBundleIdentifier:identity.appId+'.helper'+(suffix?'.'+suffix.slice(2,-1):'')};
   for(const [key,value]of Object.entries(values))cp.execFileSync('/usr/bin/plutil',['-replace',key,'-string',value,path.join(helper,'Contents/Info.plist')],{stdio:'pipe',timeout:10000});
  }
  fs.copyFileSync(path.join(sourceRoot,'assets/icons/icon-dev.icns'),path.join(app,'Contents/Resources/icon.icns'));
  cp.execFileSync('/usr/bin/plutil',['-replace','CFBundleIconFile','-string','icon.icns',info],{stdio:'pipe',timeout:10000});
  writeUsageDescriptions(app);
  await signContainer(app);
  return verifyContainer(app);
 }finally{fs.rmdirSync(allocation);}
}
module.exports={prepareSignedContainer,refreshSignedContainerIcon,verifyContainer,containerPath,assertNotInUse};
if(require.main===module)(process.argv.includes('--refresh-icon')?refreshSignedContainerIcon():prepareSignedContainer()).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error.message);process.exitCode=1;});
