#!/usr/bin/env node
'use strict';
// Native packaging only. Never uploads source, artifacts, logs or credentials.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync,execFileSync}=require('node:child_process');
const receiptCustody=require('./package-build-receipt.cjs');
const {parseWaitingFrame}=require('./heavy-deploy-lease-disk-admission.cjs');
const runningCapacity=require('./package-output-build-capacity.cjs');
const root=path.resolve(__dirname,'../..');
function need(value,message='Native package build validation failed'){if(!value)throw Error(message);}
// A failed child build used to surface only the generic sentence above. Say how it
// ended and show the last lines it wrote, minus disk-capacity frames handled elsewhere.
function childFailure(label,result){
 const ended=result.error?(result.error.code||result.error.message):result.signal?'signal '+result.signal:'exit '+result.status;
 const tail=String(result.stderr||'').split(/\r?\n/).filter(line=>line.trim()&&!line.includes('heavy-deploy-disk-capacity-v1')).slice(-12).join('\n').slice(-2000);
 return label+' failed ('+ended+')'+(tail?':\n'+tail:'; it wrote nothing to stderr');
}
function signingPolicy(packageName,platform,policy=platform==='win'?'unsigned-user-accepted':'signed'){
 need(['signed','unsigned-user-accepted','unsigned-build-only'].includes(policy)&&
  (policy==='signed'||platform==='win'),'Package build refused: signing policy '+policy+' is not allowed for '+platform);return policy;
}
// Only the device supervisor's attempt scratch is disposable. It releases
// this directory on command closure and retains it for interrupted commands.
// The packagers create their own protected children and copy the resources
// into the app. Receipts, logs and publication outputs stay in the workspace.
function windowsDesktopScratch(env,source){
 const dir=env.TMPDIR;
 if(!dir||env.TEMP!==dir||env.TMP!==dir||!path.isAbsolute(dir)||
    env.AGLIT_PIPELINE_SOURCE_COMMIT!==source||!env.AGLIT_PIPELINE_RUN_ID||
    env.AGLIT_PIPELINE_RESULT_FILE!==path.join(path.dirname(dir),'command-result.json')||
    !/\\external\\commands(?:\\[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}){2}\\tmp-[a-z0-9]{6}$/i.test(dir))return null;
 const stat=fs.lstatSync(dir);
 need(stat.isDirectory()&&!stat.isSymbolicLink()&&fs.realpathSync(dir)===dir,'Original Windows command scratch required');
 return dir;
}
function buildInside(packageName,platform,policy,reservation){
 // Store packaging is a separate admitted child after the original Host build.
 need(process.env.AGLIT_CUSTOMER_WINDOWS_STORE_MODE===undefined&&process.env.AGLIT_CUSTOMER_WINDOWS_STORE_RESOURCES===undefined,'Package build refused: Windows Store packaging variables are set; Store packaging runs as its own step');
 policy=signingPolicy(packageName,platform,policy);const unsigned=policy!=='signed';
 need(['desktop-app','host-app'].includes(packageName)&&platform===(process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null),'Package build refused: '+packageName+' for '+platform+' cannot be built on '+process.platform+' '+process.arch);
 const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 // Match build-info's full dirty check before creating the release workspace.
 need(!git(['status','--porcelain']),'Package build refused: the build source has uncommitted or untracked files:\n'+git(['status','--porcelain']).split(/\r?\n/).slice(0,10).join('\n'));
 // Committed configuration/examples are part of the frozen source. Private
 // operator files remain forbidden; the child uses publicConfig below.
 for(const directory of [root,path.join(root,'packages',packageName)])for(const name of fs.readdirSync(directory)){
  if(name!=='.env'&&!name.startsWith('.env.'))continue;
  const file=path.join(directory,name),relative=path.relative(root,file).split(path.sep).join('/');
  need(fs.lstatSync(file).isFile(),'Private environment files are forbidden in native build inputs');
  let committed;try{committed=execFileSync('git',['show','HEAD:'+relative],{cwd:root,stdio:['ignore','pipe','ignore']});}catch{need(false,'Private environment files are forbidden in native build inputs');}
  need(fs.readFileSync(file).equals(committed),'Environment build inputs differ from the frozen source');
 }
 const source=git(['rev-parse','HEAD']);
 if(packageName==='host-app'&&platform==='mac')require('./customer-macos-app-icon.cjs').materializeMacAppIcon(root,source);
 const version=require('./package-release-version.cjs').packageVersion(root,packageName,source,require('./package-release-version.cjs').continuousSource(source));
 const operation=process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
 need(operation===undefined||/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(operation),'Package build refused: AGLIT_PIPELINE_RESOURCE_JOB_ID is not a job id');
 const reserved=reservation?receiptCustody.assertBuildReservation(reservation,packageName,platform,root,source,operation):null;
 const suffix=operation??(reserved?reserved.outputSuffix:crypto.randomUUID());
 need(platform!=='mac'||reserved,'A Mac package build needs its reserved output');
 const outputs=reserved?reserved.outputs:receiptCustody.plannedOutputs(root,packageName,platform,suffix,undefined,source);
 const workspace=outputs.workspace;
 if(reserved?.allocation){require('./package-output-lifecycle.cjs').assertAllocation(reservation);require('./package-output-allocation.cjs').allocate(reserved.allocation);}
 else{fs.mkdirSync(path.dirname(workspace),{recursive:true,mode:0o700});fs.mkdirSync(workspace,{mode:0o700});}
 const timingFile=path.join(workspace,'timings.jsonl');
 const timing=require('./release-timings.cjs');
 const log=fs.openSync(path.join(workspace,'build.log'),'wx',0o600);
 const run=(args,env,stage='package')=>timing.measureSync(stage,()=>{const r=spawnSync(process.execPath,args,{cwd:root,env,stdio:['ignore',log,log]});need(!r.error&&r.status===0,'Native package step failed: '+args[0]+'. See '+path.join(workspace,'build.log'));});
 const env={...process.env,NODE_ENV:'production',AGLIT_PACKAGE_RELEASE_VERSION:version,AGLIT_GITHUB_RELEASE:'1',AGLIT_GITHUB_RELEASE_PACKAGE:packageName,AGLIT_GITHUB_RELEASE_TIMINGS:timingFile,AGLIT_RELEASE_DIR:outputs.outputDirectory,AGLIT_FORCE_WIN_SIGN:platform==='win'?(unsigned?'0':'1'):process.env.AGLIT_FORCE_WIN_SIGN};
 if(platform==='mac'){
  const manager=require('./native-package-manager.cjs').nativePackageManager('pnpm');
  if(path.isAbsolute(manager.executable))env.PATH=path.dirname(manager.executable)+path.delimiter+(env.PATH||'');
 }
 if(platform==='win')env.PSModulePath=path.join(env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/Modules');
 process.env.AGLIT_GITHUB_RELEASE_TIMINGS=timingFile;
 try{
  if(packageName==='desktop-app'){
   if(platform==='mac'){
    try {
     const verificationKey = path.join(require('node:os').homedir(), '.aglit-ai/pipelines/operator-credentials/desktop-runtime-verification.pem');
     const bytes = require('./pipeline-operator-config.cjs').readOperatorFile(verificationKey, {bound: true, maximumBytes: 8192});
     need(bytes, 'Mac Desktop runtime verification key is missing');
     const key = crypto.createPublicKey(bytes);
     const keyId = crypto.createHash('sha256').update(key.export({type: 'spki', format: 'der'})).digest('hex');
     need(key.asymmetricKeyType === 'ed25519' && keyId === 'aca0642145c9026ddc7be93cecaad7dc02a8f63609a56f8beeaeda13ec551d63',
      'Mac Desktop runtime verification key differs from the reviewed signer');
     env.AGLIT_RUNTIME_RELEASE_PUBLIC_KEY = key.export({type: 'spki', format: 'pem'});
    } catch(error){fs.writeSync(log,error.message+'\n');throw error;}
   }
   if(platform==='mac'){
    // Prepare the full frozen graph before the SDK prebuild can replace it.
    run(['-e',"require('./scripts/deploy/package-build-dependencies.cjs').ensurePackageDependencies('packages/desktop-app')"],env,'dependencies');
    env.AGLIT_MAC_DESKTOP_DEPENDENCIES_ROOT=root;
    const vmGuestManifest=process.env.AGLIT_DESKTOP_MAC_VM_GUEST_MANIFEST;
    if(vmGuestManifest){
     const output=path.join(workspace,'desktop-mac-vm-runtime');
     run(['scripts/deploy/build-mac-store-runtime.cjs','--desktop','--output',output,'--node-headers',workspace,
       '--version',version,'--guest-manifest',vmGuestManifest],env,'desktop-native-vm');
     env.AGLIT_DESKTOP_MAC_VM_RUNTIME_BUILD=path.join(output,'runtime-build.json');
    }
   }
   const scratch=platform==='win'?windowsDesktopScratch(env,source):null;
   const toolId=suffix.slice(0,8);
   if(['mac','win'].includes(platform)){
    env.AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY=scratch?path.join(scratch,'oauth-'+toolId):path.join(workspace,'oauth-proxy');
    run(['scripts/dev/stage-oauth-proxy.mjs',env.AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY],env);
   }
   if(platform==='win'&&process.env.AGLIT_DESKTOP_WINDOWS_VM_NATIVE_INPUT){
    need(unsigned||require('../../packages/desktop-app/scripts/utils/windows-artifact-signing.cjs').settings(env),
      'Signed Windows Desktop VM builds require the existing Windows Artifact Signing configuration');
    run(['-e',"require('./scripts/deploy/package-build-dependencies.cjs').ensurePackageDependencies('packages/desktop-app')"],env,'dependencies');
    // The native compiler creates its protected compiler-job under this tree.
    // Its custody check requires an output inside the frozen repository.
    const nativeOutput=path.join(workspace,'desktop-openvmm');
    const pin=env.AGLIT_DESKTOP_WINDOWS_VM_NATIVE_INPUT_SHA256;
    need(/^[a-f0-9]{64}$/.test(pin||''),'Windows Desktop VM native input must be pinned in the Desktop runner descriptor');
    // The staging identity of this same commit already built these inputs; they
    // do not depend on the identity. admit() checks the source and every file.
    const earlier=env.AGLIT_DESKTOP_WINDOWS_VM_REUSE;delete env.AGLIT_DESKTOP_WINDOWS_VM_REUSE;
    let reused=false;
    if(earlier)try{require('./build-desktop-windows-vm.cjs').admit(earlier,source);reused=true;}
     catch(error){fs.writeSync(log,'Earlier Windows VM build not reused: '+error.message+'\n');}
    if(!reused)run(['scripts/deploy/build-desktop-windows-vm.cjs',source,nativeOutput,env.AGLIT_DESKTOP_WINDOWS_VM_NATIVE_INPUT,pin],
      env,'desktop-native-vm');
    env.AGLIT_DESKTOP_WINDOWS_VM_BUILD=reused?earlier:nativeOutput;
   }
   if(platform==='win'&&(process.env.AGLIT_BUNDLE_RUNTIME_TOOLS||'').trim()!=='0')require('../../packages/desktop-app/scripts/utils/windows-claude-package.cjs').prepareWindowsClaude({projectRoot:root,packageNodeModules:path.join(root,'packages/desktop-app/node_modules')});
   // The normal deploy command requires production configuration. Public builds
   // use only these checked-in public values, never the operator's env files.
   const publicConfig=path.join(workspace,'public-config');
   const publicBytes=Buffer.from('NODE_ENV=production\nVITE_PUBLIC_API_BASE_URL=https://console.aglit.ai/api\n');
   if(platform==='win'){
    const custody=require('./customer-controller-windows-custody.cjs');
    custody.createPrivateWindowsChild(workspace,publicConfig);
    custody.writePrivateWindowsFile(path.join(publicConfig,'.env.production'),publicBytes);
   }else{fs.mkdirSync(publicConfig,{mode:0o700});fs.writeFileSync(path.join(publicConfig,'.env.production'),publicBytes,{flag:'wx',mode:0o600});}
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
   env.AGLIT_BUILD_OBFUSCATE_FIRST_PARTY='1';
   if(unsigned){
    const signerNames=['CSC_LINK','WIN_CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD','WIN_CERT_SUBJECT','WIN_CERT_SHA1','WIN_CERTIFICATE_SUBJECT','WIN_CERTIFICATE_SHA1','AGLIT_WIN_CERT_SUBJECT','AGLIT_WIN_CERT_SHA1','AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT','AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT',...require('../../packages/desktop-app/scripts/utils/windows-artifact-signing.cjs').ENVIRONMENT_NAMES];
    need(!signerNames.some(name=>Boolean(env[name])),'Unsigned Windows build refused: signing variables are set ('+signerNames.filter(name=>Boolean(env[name])).join(', ')+')');
    Object.assign(env,{AGLIT_GITHUB_WINDOWS_SIGNING_POLICY:policy,SKIP_CODE_SIGNING:'1',CSC_IDENTITY_AUTO_DISCOVERY:'false'});
   }
   run(['packages/desktop-app/scripts/deploy.js','--build-only','--no-bump','--no-pull','--skip-startup-cleanup','--skip-checks',unsigned?'--no-sign':'--sign'],env);
   return env.AGLIT_RELEASE_DIR;
  }
  need(!process.env.AGLIT_CUSTOMER_WINDOWS_ALLOW_UNSIGNED_MANAGED,'Package build refused: AGLIT_CUSTOMER_WINDOWS_ALLOW_UNSIGNED_MANAGED is set');
  const vendor=Object.hasOwn(env,'AGLIT_CUSTOMER_SETUP_SOURCE');
  need(!vendor||platform==='mac'&&env.AGLIT_CUSTOMER_SETUP_SOURCE==='official-vendor-image','Package build refused: a vendor setup source is only valid for a Mac build from the official vendor image');
  need(!vendor||!Object.hasOwn(env,'AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST'),'Package build refused: a vendor build must not set AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST');
  need(vendor||!Object.hasOwn(env,'AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST'),'Package build refused: AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST is only valid for a vendor build');
  const keys=platform==='mac'?['AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST',vendor?'AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST':'AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST','AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST','APPLE_NOTARY_PROFILE']:['AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_WINDOWS_OPENVMM_ASSETS','AGLIT_CUSTOMER_WINDOWS_CODEX_MSIX','AGLIT_CUSTOMER_WINDOWS_TRANSPORT_NODE',...(unsigned?[]:['AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT','AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT'])];
  for(const key of keys)need(typeof env[key]==='string'&&env[key].length>0,'Package build refused: required build input '+key+' is missing');
  const controller=outputs.controllerOutput;
  const schema=require(vendor?'./customer-controller-entry-v2.schema.json':'./customer-controller-entry.schema.json');
  const entry=Object.fromEntries(Object.entries(schema.properties).map(([key,rule])=>[key,key==='sourceCommit'?source:key==='version'?version:rule.const]));
  const entryPath=path.join(workspace,'customer-controller-entry.json');fs.writeFileSync(entryPath,JSON.stringify(entry),{flag:'wx',mode:0o600});
  Object.assign(env,{AGLIT_CUSTOMER_ENTRY_MANIFEST:entryPath,AGLIT_CUSTOMER_CONTROLLER_BUILD:path.join(controller,'customer-controller-build.json'),AGLIT_CUSTOMER_OUTPUT_DIR:outputs.customerOutput});
  if(platform==='win')Object.assign(env,{AGLIT_CUSTOMER_WINDOWS_SIGNED:unsigned?'0':'1',CSC_IDENTITY_AUTO_DISCOVERY:'false'});
  else env.CSC_NAME='Aglit AI, Inc. (8DVJD3J343)';
  run(['packages/desktop-app/scripts/build-store-controller.cjs',controller],env);
  if(['mac','win'].includes(platform)){
   env.AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY=path.join(workspace,'oauth-proxy');
   run(['scripts/dev/stage-oauth-proxy.mjs',env.AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY],env);
  }
  const {toolchainPath,toolchainRequire}=require('./store-controller-toolchain.cjs');
  const own=toolchainRequire(root);
  run([own.resolve('electron-builder/cli.js'),'--publish','never','--projectDir',path.join(root,toolchainPath()),'--config',path.join(root,platform==='mac'?'packages/desktop-app/electron-builder.customer.config.cjs':'packages/desktop-app/electron-builder.windows-controller.config.cjs'),...(platform==='mac'?['--mac','--arm64','--dir']:['--win','--x64'])],env);
  if(platform==='win')return env.AGLIT_CUSTOMER_OUTPUT_DIR;
  const output=outputs.outputDirectory;
  run(['scripts/deploy/package-customer-mac.cjs','--app',path.join(env.AGLIT_CUSTOMER_OUTPUT_DIR,'mac-arm64/Aglit AI.app'),'--output',output,'--version',version,'--source',source,'--identity','Developer ID Application: Aglit AI, Inc. (8DVJD3J343)','--notary-profile',env.APPLE_NOTARY_PROFILE],env);
  return output;
 }finally{fs.closeSync(log);if(fs.existsSync(timingFile))fs.writeFileSync(path.join(workspace,'timing-summary.json'),JSON.stringify({package:packageName,platform,sourceCommit:source,stages:timing.summarize(timingFile)},null,2)+'\n',{flag:'wx',mode:0o600});}
}
// The build's phase timings, for the step log, where run records keep them.
// They were only in the build workspace, so the Windows build could not be
// broken down from Mike (fast Production path, 2026-12-17). Numbers only. The
// caller prints this: the build child's own output is parsed for its one result.
function buildPhases(directory){
 const workspace=path.dirname(directory),file=path.join(workspace,'build.log'),phases=[];
 const stat=fs.statSync(file,{throwIfNoEntry:false});
 if(!stat?.isFile()||stat.size>128*1024*1024)return null;
 for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
  if(line.length>8192||!line.startsWith('{"buildTiming":'))continue;
  try{const {product,stage,startedAt,elapsedMs,status}=JSON.parse(line).buildTiming;
   if(typeof stage==='string'&&Number.isSafeInteger(elapsedMs))phases.push({product,stage,startedAt,elapsedMs,status});}catch{}
 }
 let stages={};try{stages=JSON.parse(fs.readFileSync(path.join(workspace,'timing-summary.json'),'utf8')).stages||{};}catch{}
 return {stages,buildTiming:phases};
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
function legacyBuild(packageName,platform,policy,reservation){
 policy=signingPolicy(packageName,platform,policy);
 const env={...process.env};
 if(reservation)env.AGLIT_PACKAGE_BUILD_RESERVATION=JSON.stringify(reservation);else delete env.AGLIT_PACKAGE_BUILD_RESERVATION;
 const result=spawnSync(process.execPath,[path.join(__dirname,'with-heavy-deploy-lease.js'),'--label','github-package-build','--wait-ms','60000','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',process.execPath,__filename,'--inside',packageName,platform,'--windows-signing-policy',policy],{cwd:root,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:65536});
 const capacity=terminalCapacityFailure(result);
 if(capacity)throw Object.assign(Error(JSON.stringify(capacity)),{capacityReason:capacity.capacityReason});
 need(!result.error&&result.status===0,childFailure('The package build',result));
 const records=result.stdout.split(/\r?\n/).filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
 need(records.length===1&&path.isAbsolute(records[0].releaseDirectory),'The package build reported '+records.length+' release directories; exactly one absolute path is required');return records[0].releaseDirectory;
}
async function ownedWindowsBuild(packageName,platform,policy,reservation){
 need(platform==='win'&&process.platform==='win32'&&process.arch==='x64','A Windows package build needs a Windows x64 host (this is '+process.platform+' '+process.arch+', building '+platform+')');
 let operation;
 const source=receiptCustody.sourceHead(root),continuous=require('./package-release-version.cjs').continuousSource(source);
 const version=require('./package-release-version.cjs').packageVersion(root,packageName,source,continuous);
 if(!reservation){
  if(packageName==='desktop-app'&&(process.env.AGLIT_DESKTOP_ENVIRONMENT==='staging'||process.env.AGLIT_STAGING_QUALIFICATION_COMMIT!==undefined))
   require('./managed-chrome-extension-version.cjs').verifyPackagingRevision(root);
  operation=await receiptCustody.begin({packageName,platform,sourceRoot:root,source,version,stateFile:receiptCustody.stateFile(root,packageName),selectReceipt:false});reservation=operation.reservation;
 }
 try{
  const original=receiptCustody.assertBuildReservation(reservation,packageName,platform,root,source,process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID);
  const result=require('./windows-build-output-custody.cjs').runBuild(reservation,policy);
  // Preserve the original allocating capacity frame and its native exit code.
  const capacity=terminalCapacityFailure(result);if(capacity)throw Object.assign(Error(JSON.stringify(capacity)),{capacityReason:capacity.capacityReason});
  need(!result.error&&!result.signal&&result.status===0,childFailure('The Windows package build',result));
   need(receiptCustody.sourceHead(root)===source,'The build source moved from '+source.slice(0,10)+' while the Windows package was building');
  const records=result.stdout.split(/\r?\n/).filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
  need(records.length===1&&Object.keys(records[0]).join(',')==='releaseDirectory'&&records[0].releaseDirectory===original.outputs.outputDirectory,'The Windows package build reported '+records.length+' results; exactly its reserved release directory is required');
  const directory=records[0].releaseDirectory;
  if(operation){await operation.publish({source,version,platform,directory,continuous,windowsSigningPolicy:policy,...(receiptCustody.selectedEnvironment(packageName)?{aglitDesktopEnvironment:receiptCustody.selectedEnvironment(packageName)}:{}),assets:await receiptCustody.assets(directory,version,packageName,platform)});await operation.finish(true);}
  return directory;
 }catch(error){if(operation)try{await operation.finish(false);}catch{/* Preserve original operation and native job evidence. */}throw error;}
}
async function ownedBuild(packageName,platform,policy,reservation){
 let operation,removeCancellation=()=>{},closeCapacity=()=>{};
 if(!reservation){
  const source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  const version=require('./package-release-version.cjs').packageVersion(root,packageName,source,require('./package-release-version.cjs').continuousSource(source));
  operation=await receiptCustody.begin({packageName,platform,sourceRoot:root,source,version,stateFile:receiptCustody.stateFile(root,packageName),selectReceipt:false});reservation=operation.reservation;
 }
 try{
  const lifecycle=require('./package-output-lifecycle.cjs'),execution=lifecycle.beginExecution(reservation);
  // Already in-flight v1 reservations remain on their exact original paths.
  if(!execution)return legacyBuild(packageName,platform,policy,reservation);
  const context=lifecycle.context(reservation),allocation=require('./package-output-allocation.cjs').original(context.capsule,context.record.allocationSha256);
  const env={...process.env,...execution.env,AGLIT_PACKAGE_BUILD_RESERVATION:JSON.stringify(reservation)};
  const args=[path.join(__dirname,'with-heavy-deploy-lease.js'),'--label','github-package-build','--wait-ms','60000','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',process.execPath,__filename,'--inside',packageName,platform,'--windows-signing-policy',policy];
  let child,nativeClosed=false,nativeExited=false,cancelled=false;
  const handlers=new Map(['SIGINT','SIGTERM'].map(name=>[name,()=>{cancelled=true;if(child&&!nativeClosed)child.kill(name);} ]));
  for(const [name,handler]of handlers)process.on(name,handler);
  removeCancellation=()=>{for(const [name,handler]of handlers)process.off(name,handler);};
  child=spawn(process.execPath,args,{cwd:root,env,stdio:['ignore','pipe','pipe']});
  child.once('exit',()=>{nativeExited=true;});
  let stdout='',stderr='',failure,overflow=false;
  const completion=new Promise(resolve=>{child.once('error',error=>{failure=error;});child.once('close',(status,signal)=>{nativeClosed=true;resolve({status,signal,pid:child.pid,error:failure,kind:'native-child-close',exitCode:status});});});
  for(const [stream,name] of [[child.stdout,'stdout'],[child.stderr,'stderr']]){stream.setEncoding('utf8');stream.on('data',chunk=>{if(overflow)return;if(Buffer.byteLength(stdout)+Buffer.byteLength(stderr)+Buffer.byteLength(chunk)>65536){overflow=true;failure=Error('Native package output exceeded its bound');child.kill('SIGTERM');return;}if(name==='stdout')stdout+=chunk;else stderr+=chunk;});}
  try{
   if(child.pid){
    execution.spawned(child);
    closeCapacity=runningCapacity.watch([allocation.artifactRoot,allocation.capsule],error=>{
     if(nativeExited||nativeClosed)return;
     failure??=error;child.kill('SIGTERM');
    });
   }
  }catch(error){failure??=error;if(!nativeExited&&!nativeClosed)child.kill('SIGTERM');}
  const result=await completion;closeCapacity();closeCapacity=()=>{};if(cancelled&&!failure)failure=Error('Native package build cancelled after original child close');result.stdout=stdout;result.stderr=stderr;result.error=failure;
  let closure;try{if(child.pid)closure=execution.complete(result);}catch(error){if(!failure)failure=error;}
  if(failure||result.signal||result.status!==0){
   try{fs.writeFileSync(path.join(context.capsule,'native-command-output.json'),JSON.stringify({exitCode:result.status,signal:result.signal,stdout,stderr,...(failure?{nativeAdmissionError:{name:failure.name,code:failure.code??null,message:String(failure.message).slice(0,1000)}}:{})})+'\n',{flag:'wx',mode:0o600});}
   catch{console.error('Native package command output unavailable; original custody is unchanged.');}
   if(!runningCapacity.frame(failure)&&!terminalCapacityFailure(result)){const redact=text=>String(text||'').replace(/\b(Bearer|Basic)\s+[^\s"']+/gi,'$1 [redacted]').replace(/(token|secret|password|passwd|authorization|api[_-]?key)(["'\s:=]+)[^\s"']+/gi,'$1$2[redacted]').replace(/\b(npm_|gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g,'[redacted]');const tail=(text,limit)=>{const value=redact(text);return value.length>limit?'…'+value.slice(-limit):value;};console.error('Native package build failed: exit='+result.status+' signal='+(result.signal||'none')+(failure?' error='+redact(failure.message).slice(0,500):''));if(stderr)console.error('--- native build stderr (tail) ---\n'+tail(stderr,6000));if(stdout)console.error('--- native build stdout (tail) ---\n'+tail(stdout,2000));}
  }
  if(runningCapacity.frame(failure))throw failure;
  const capacity=terminalCapacityFailure(result);if(capacity)throw Object.assign(Error(JSON.stringify(capacity)),{capacityReason:capacity.capacityReason});
  need(!failure&&!result.error&&!result.signal&&result.status===0&&closure?.closed===true,'Native package build failed. See '+path.join(allocation.outputs.workspace,'build.log'));
  const records=stdout.split(/\r?\n/).filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));need(records.length===1&&path.isAbsolute(records[0].releaseDirectory),'The package build reported '+records.length+' release directories; exactly one absolute path is required');
  const directory=records[0].releaseDirectory;
  if(operation){const source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),version=require('./package-release-version.cjs').packageVersion(root,packageName,source,require('./package-release-version.cjs').continuousSource(source));await operation.publish({source,version,platform,directory,continuous:require('./package-release-version.cjs').continuousSource(source),windowsSigningPolicy:policy,...(receiptCustody.selectedEnvironment(packageName)?{aglitDesktopEnvironment:receiptCustody.selectedEnvironment(packageName)}:{}),assets:await receiptCustody.assets(directory,version,packageName,platform)});await operation.finish(true);}
  return directory;
 }catch(error){closeCapacity();if(operation){try{await operation.finish(false);}catch{/* Preserve original output and custody. */}}throw error;}finally{closeCapacity();removeCancellation();}
}
async function prepareReadBuild(packageName,platform,policy,consumer){
 need(process.platform==='darwin'&&platform==='mac'&&['github-existing-publication-input','r2-customer-input','pipeline-customer-download-input'].includes(consumer),'Exact native package read handoff required');signingPolicy(packageName,platform,policy);
 const source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),continuous=require('./package-release-version.cjs').continuousSource(source);
 const version=require('./package-release-version.cjs').packageVersion(root,packageName,source,continuous);
 const operation=await receiptCustody.begin({packageName,platform,sourceRoot:root,source,version,stateFile:receiptCustody.stateFile(root,packageName),selectReceipt:false});let finished=false;
 return {reservation:operation.reservation,
  async complete(directory){
   need(!finished,'Original package read handoff already finished');
   const input=await require('./package-output-use.cjs').beginPrepared(directory,consumer,operation.reservation);
   try{await operation.publish({source,version,platform,directory,continuous,windowsSigningPolicy:policy,...(receiptCustody.selectedEnvironment(packageName)?{aglitDesktopEnvironment:receiptCustody.selectedEnvironment(packageName)}:{}),assets:await receiptCustody.assets(directory,version,packageName,platform)});await operation.finish(true);finished=true;return input;}
   catch(error){try{await input.close();}catch{/* Unclosed original read remains protected. */}throw error;}
  },
  async failed(){if(!finished){finished=true;try{await operation.finish(false);}catch{/* Preserve unfinished original custody. */}}},
 };
}
function build(packageName,platform,policy,reservation){
 policy=signingPolicy(packageName,platform,policy);
 return platform==='mac'&&process.platform==='darwin'?ownedBuild(packageName,platform,policy,reservation):platform==='win'&&process.platform==='win32'?ownedWindowsBuild(packageName,platform,policy,reservation):legacyBuild(packageName,platform,policy,reservation);
}
async function main(){try{const args=process.argv.slice(2),inside=args[0]==='--inside';if(inside)args.shift();need(args.length===2||args.length===4&&args[2]==='--windows-signing-policy','Usage: build-github-package.cjs <package> <platform> [--windows-signing-policy <policy>]');const policy=signingPolicy(args[0],args[1],args[3]);const metadata=process.env.AGLIT_PACKAGE_BUILD_RESERVATION;need(metadata===undefined||metadata.length<=16384,'Package build refused: build metadata exceeds 16384 characters');const reservation=metadata===undefined?undefined:JSON.parse(metadata);const releaseDirectory=await (inside?buildInside:build)(args[0],args[1],policy,reservation);console.log(JSON.stringify({releaseDirectory}));}catch(error){const running=runningCapacity.frame(error),frame=parseWaitingFrame(error?.message);if(running){console.error(JSON.stringify(running));process.exitCode=75;}else if(frame&&error.capacityReason===frame.capacityReason){console.error(JSON.stringify(frame));process.exitCode=75;}else{const site=String(error?.stack||'').match(/at buildInside \([^\n]+?:(\d+):\d+\)/);console.error(JSON.stringify({kind:'native-package-build-failure-v1',errorClass:['Error','TypeError','SyntaxError','RangeError'].includes(error?.name)?error.name:'Other',code:['ENOENT','EACCES','EPERM','MODULE_NOT_FOUND'].includes(error?.code)?error.code:null,insideLine:site?Number(site[1]):null}));console.error('Native package build stopped; private build logs are retained locally. Nothing was uploaded.');process.exitCode=1;}}}
if(require.main===module)main();
module.exports={build,prepareReadBuild,buildPhases};
