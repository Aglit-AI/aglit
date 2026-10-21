#!/usr/bin/env node
'use strict';
// Native packaging only. Never uploads source, artifacts, logs or credentials.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
const receiptCustody=require('./package-build-receipt.cjs');
const {parseWaitingFrame}=require('./heavy-deploy-lease-disk-admission.cjs');
const root=path.resolve(__dirname,'../..');
function need(value){if(!value)throw Error('Native GitHub package prerequisites are incomplete');}
function signingPolicy(packageName,platform,policy='signed'){
 need(['signed','unsigned-user-accepted','unsigned-build-only'].includes(policy)&&
  (policy==='signed'||platform==='win'));return policy;
}
function buildInside(packageName,platform,policy='signed',reservation){
 policy=signingPolicy(packageName,platform,policy);const unsigned=policy!=='signed';
 need(['desktop-app','host-app'].includes(packageName)&&platform===(process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null));
 const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 // Match build-info's full dirty check before creating the release workspace.
 need(!git(['status','--porcelain']));
 for(const directory of [root,path.join(root,'packages',packageName)])need(!fs.readdirSync(directory).some(name=>name==='.env'||name.startsWith('.env.')));
 const source=git(['rev-parse','HEAD']);
 const version=require('./package-release-version.cjs').packageVersion(root,packageName,source,process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source);
 const operation=process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
 need(operation===undefined||/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(operation));
 const reserved=reservation?receiptCustody.assertBuildReservation(reservation,packageName,platform,root,source,operation):null;
 const suffix=operation??(reserved?reserved.outputSuffix:crypto.randomUUID());
 const outputs=receiptCustody.plannedOutputs(root,packageName,platform,suffix);
 const workspace=outputs.workspace;
 fs.mkdirSync(path.dirname(workspace),{recursive:true,mode:0o700});fs.mkdirSync(workspace,{mode:0o700});
 const timingFile=path.join(workspace,'timings.jsonl');
 const timing=require('./release-timings.cjs');
 const log=fs.openSync(path.join(workspace,'build.log'),'wx',0o600);
 const run=(args,env,stage='package')=>timing.measureSync(stage,()=>{const r=spawnSync(process.execPath,args,{cwd:root,env,stdio:['ignore',log,log]});need(!r.error&&r.status===0);});
 const env={...process.env,NODE_ENV:'production',AGLIT_PACKAGE_RELEASE_VERSION:version,AGLIT_GITHUB_RELEASE:'1',AGLIT_GITHUB_RELEASE_PACKAGE:packageName,AGLIT_GITHUB_RELEASE_TIMINGS:timingFile,AGLIT_RELEASE_DIR:path.join(workspace,'artifacts'),AGLIT_FORCE_WIN_SIGN:platform==='win'?(unsigned?'0':'1'):process.env.AGLIT_FORCE_WIN_SIGN};
 if(platform==='win')env.PSModulePath=path.join(env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/Modules');
 process.env.AGLIT_GITHUB_RELEASE_TIMINGS=timingFile;
 try{
  if(packageName==='desktop-app'){
   // The normal deploy command requires production configuration. Public builds
   // use only these checked-in public values, never the operator's env files.
   const publicConfig=path.join(workspace,'public-config');fs.mkdirSync(publicConfig,{mode:0o700});
   fs.writeFileSync(path.join(publicConfig,'.env.production'),'NODE_ENV=production\nVITE_PUBLIC_API_BASE_URL=https://console.aglit.ai/api\n',{flag:'wx',mode:0o600});
   env.AGLIT_DEPLOY_CONFIG_ROOT=publicConfig;delete env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT;
   // Executable API output is built normally; declarations are developer output.
   env.AGLIT_SKIP_API_DECLARATIONS='1';
   // Electron's broad semantic check also traverses worker-only type contracts.
   // Keep the actual esbuild runtime/private-closure checks in the normal build.
   env.AGLIT_SKIP_ELECTRON_TYPE_CHECK='1';
   // Public native and subsequent runtime updates use the same minified code
   // preset. Operator launch flags must never enable distributable source maps.
   env.AGLIT_BUILD_RUNTIME_RELEASE='1';
   env.AGLIT_ELECTRON_SOURCEMAP='0';
   env.AGLIT_VITE_MINIFY='1';
   if(unsigned){
    const signerNames=['CSC_LINK','WIN_CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD','GCP_KMS_KEY_URI','GCP_SIGNING_CERT_PATH','WIN_CERT_SUBJECT','WIN_CERT_SHA1','WIN_CERTIFICATE_SUBJECT','WIN_CERTIFICATE_SHA1','AGLIT_WIN_CERT_SUBJECT','AGLIT_WIN_CERT_SHA1','AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT','AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT'];
    need(!signerNames.some(name=>Boolean(env[name])));
    Object.assign(env,{AGLIT_GITHUB_WINDOWS_SIGNING_POLICY:policy,SKIP_CODE_SIGNING:'1',CSC_IDENTITY_AUTO_DISCOVERY:'false'});
   }
   if(platform==='mac'){timing.skip('app-notarize');timing.skip('dmg-notarize');}
   run(['packages/desktop-app/scripts/deploy.js','--build-only','--no-bump','--no-pull','--skip-startup-cleanup','--skip-checks','--sign'],env);
   return env.AGLIT_RELEASE_DIR;
  }
  need(!process.env.AGLIT_CUSTOMER_WINDOWS_ALLOW_UNSIGNED_MANAGED);
  const vendor=Object.hasOwn(env,'AGLIT_CUSTOMER_SETUP_SOURCE');
  need(!vendor||platform==='mac'&&env.AGLIT_CUSTOMER_SETUP_SOURCE==='official-vendor-image');
  need(!vendor||!Object.hasOwn(env,'AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST'));
  need(vendor||!Object.hasOwn(env,'AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST'));
  const keys=platform==='mac'?['AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS',vendor?'AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST':'AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST','AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST','APPLE_NOTARY_PROFILE']:['AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS',...(unsigned?[]:['AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT','AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT'])];
  for(const key of keys)need(typeof env[key]==='string'&&env[key].length>0);
  const controller=outputs.controllerOutput;
  const schema=require(vendor?'./customer-controller-entry-v2.schema.json':'./customer-controller-entry.schema.json');
  const entry=Object.fromEntries(Object.entries(schema.properties).map(([key,rule])=>[key,key==='sourceCommit'?source:key==='version'?version:rule.const]));
  const entryPath=path.join(workspace,'customer-controller-entry.json');fs.writeFileSync(entryPath,JSON.stringify(entry),{flag:'wx',mode:0o600});
  Object.assign(env,{AGLIT_CUSTOMER_ENTRY_MANIFEST:entryPath,AGLIT_CUSTOMER_CONTROLLER_BUILD:path.join(controller,'customer-controller-build.json'),AGLIT_CUSTOMER_OUTPUT_DIR:outputs.customerOutput});
  if(platform==='win')Object.assign(env,{AGLIT_CUSTOMER_WINDOWS_SIGNED:unsigned?'0':'1',CSC_IDENTITY_AUTO_DISCOVERY:'false'});
  else env.CSC_NAME='Aglit AI, Inc. (8DVJD3J343)';
  run(['packages/host-app/scripts/build.cjs',controller],env);
  const own=createRequire(path.join(root,'packages/host-app/package.json'));
  run([own.resolve('electron-builder/cli.js'),'--publish','never','--projectDir',path.join(root,'packages/host-app'),'--config',path.join(root,'packages/host-app',platform==='mac'?'electron-builder.customer.config.cjs':'electron-builder.windows-controller.config.cjs'),...(platform==='mac'?['--mac','--arm64','--dir']:['--win','--x64'])],env);
  if(platform==='win')return env.AGLIT_CUSTOMER_OUTPUT_DIR;
  const output=path.join(workspace,'artifacts');
  run(['scripts/deploy/package-customer-mac.cjs','--app',path.join(env.AGLIT_CUSTOMER_OUTPUT_DIR,'mac-arm64/Aglit AI.app'),'--output',output,'--version',version,'--source',source,'--identity','Developer ID Application: Aglit AI, Inc. (8DVJD3J343)','--notary-profile',env.APPLE_NOTARY_PROFILE],env);
  return output;
 }finally{fs.closeSync(log);if(fs.existsSync(timingFile))fs.writeFileSync(path.join(workspace,'timing-summary.json'),JSON.stringify({package:packageName,platform,sourceCommit:source,stages:timing.summarize(timingFile)},null,2)+'\n',{flag:'wx',mode:0o600});}
}
function terminalCapacityFailure(result){
 if(result.error||result.signal||result.status!==75||typeof result.stderr!=='string'||Buffer.byteLength(result.stderr)>128*1024)return null;
 let frame=null;
 for(const line of result.stderr.split(/\r?\n/)){
  if(!line.trim())continue;
  const parsed=parseWaitingFrame(line);
  if(parsed){if(frame)return null;frame=parsed;}
  else if(frame||line.includes('heavy-deploy-disk-capacity-v1')&&line.includes('"waiting"'))return null;
 }
 return frame;
}
function build(packageName,platform,policy='signed',reservation){
 signingPolicy(packageName,platform,policy);
 const env={...process.env};
 if(reservation)env.AGLIT_PACKAGE_BUILD_RESERVATION=JSON.stringify(reservation);else delete env.AGLIT_PACKAGE_BUILD_RESERVATION;
 const result=spawnSync(process.execPath,[path.join(__dirname,'with-heavy-deploy-lease.js'),'--label','github-package-build','--wait-ms','60000','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',process.execPath,__filename,'--inside',packageName,platform,...(policy==='signed'?[]:['--windows-signing-policy',policy])],{cwd:root,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:65536});
 const capacity=terminalCapacityFailure(result);
 if(capacity)throw Object.assign(Error(JSON.stringify(capacity)),{capacityReason:capacity.capacityReason});
 need(!result.error&&result.status===0);
 const records=result.stdout.split(/\r?\n/).filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
 need(records.length===1&&path.isAbsolute(records[0].releaseDirectory));return records[0].releaseDirectory;
}
if(require.main===module){try{const args=process.argv.slice(2),inside=args[0]==='--inside';if(inside)args.shift();need(args.length===2||args.length===4&&args[2]==='--windows-signing-policy');const policy=signingPolicy(args[0],args[1],args[3]);const metadata=process.env.AGLIT_PACKAGE_BUILD_RESERVATION;need(metadata===undefined||metadata.length<=16384);const reservation=metadata===undefined?undefined:JSON.parse(metadata);console.log(JSON.stringify({releaseDirectory:(inside?buildInside:build)(args[0],args[1],policy,reservation)}));}catch(error){const frame=parseWaitingFrame(error?.message);if(frame&&error.capacityReason===frame.capacityReason){console.error(JSON.stringify(frame));process.exitCode=75;}else{console.error('Native package build stopped; private build logs are retained locally. Nothing was uploaded.');process.exitCode=1;}}}
module.exports={build};
