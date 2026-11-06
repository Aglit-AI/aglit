#!/usr/bin/env node
"use strict";
const fs=require('node:fs'),path=require('node:path'),{builtinModules,createRequire}=require('node:module'),{execFileSync}=require('node:child_process');
const repo=path.resolve(__dirname,'../../..'),controller=path.join(repo,'packages/host-app');
const {parse,hash}=require('../../../scripts/deploy/customer-controller-package.cjs');
const {assertPublicHostBytes}=require('../../../scripts/deploy/host-release-privacy.cjs');
const {measure}=require('../../../scripts/deploy/release-timings.cjs');
const {releaseInputs,assertReleaseInputCoverage}=require('../../../scripts/deploy/package-release-inputs.cjs');
const git=args=>execFileSync('git',['-C',repo,...args],{stdio:['ignore','pipe','ignore'],encoding:'utf8'}).trim();
const windows=process.platform==='win32'?require('../../../scripts/deploy/customer-controller-windows-custody.cjs'):null;
const admitCanonicalQueues=process.platform==='darwin'?require('../../../scripts/vm/mac/customer-factory-qualification/build-supervision.cjs').admitCanonicalQueues:null;
function own(name){const file=require.resolve(name+'/package.json',{paths:[controller]});const real=fs.realpathSync(file),relative=path.relative(repo,real).split(path.sep).join('/');
 if(!relative||relative.startsWith('..')||path.isAbsolute(relative)||!relative.includes('node_modules/'))throw Error('Own task dependency installation required');
 const p=JSON.parse(fs.readFileSync(real));const lock=fs.readFileSync(path.join(repo,'pnpm-lock.yaml'),'utf8'),importer=name==='unique-names-generator'?'packages/host-setup-shared':'packages/host-app',section=lock.split('  '+importer+':\n')[1]?.split(/\n  [^ ]/)[0];
 const lines=section?.split('\n'),at=lines?.indexOf('      '+name+':'),version=at>=0?lines.slice(at+1,at+5).find(x=>x.startsWith('        version: '))?.slice(17).split('(')[0]:undefined;
 if(!version||p.version!==version)throw Error('Exact controller importer dependency required');return require(path.dirname(real));}
function sourceAllowed(relative){
 // Fixed authenticated guest transport shared with the CLI bootstrap.
 if(relative==='packages/cli/src/control.cjs')return true;
 // Pure provider contracts and their release metadata; native transport stays with the Host.
 if(['response-tools.cjs','codex-model-catalog.cjs','codex-release.json'].some(name=>relative==='packages/runtime-api/provider/'+name))return true;
 if(relative==='packages/host-app/windows-store-identity.json')return true;
 if(relative==='packages/host-setup-shared/src/billing/release-policy.json')return true;
 // Fixed same-volume clone primitive used by the admitted development shell migration.
 if(relative==='scripts/deploy/clone-controller-app.py')return true;
 // Native account clients are shared with the guest; other proxy-service source stays outside the Host.
 if(['oauth-proxy-library.ts','grok-browser-oauth.ts','codex-account-models.ts','muse-device-authorization.ts'].some(name=>relative==='packages/model-proxy-service/src/'+name))return true;
 if(['scripts/vm/windows/provision-windows-virtual-disk.ps1','scripts/vm/windows/repair-new-windows-virtual-disk-boot.ps1','scripts/vm/windows/complete-new-windows-guest-boot.ps1'].includes(relative))return true;
 if(['scripts/deploy/windows-native-chrome-extension-settings.ps1','scripts/deploy/windows-native-pipe.cjs','scripts/deploy/windows-guest-power-settings.ps1','scripts/deploy/managed-macos-tcc.py','scripts/deploy/managed-macos-customer-vendor-policy.py','scripts/deploy/install-managed-chrome-file-url-policy.sh','scripts/deploy/initialize-windows-native-chrome-profile.ps1'].includes(relative))return true;
 // Pure ordered manifest digest shared with the Desktop producer; never its runtime.
 if(relative==='packages/desktop-app/scripts/utils/build-info-fingerprint.js')return true;
 if(['public-release-selection.cjs','public-update-poll-journal.cjs','github-package-contract.cjs','github-package-release.schema.json','customer-installer-manifest.schema.json','customer-installer-windows-manifest.schema.json'].some(name=>relative==='scripts/deploy/'+name))return true;
 if(relative.includes('node_modules/'))return !/(@openai|@anthropic|gemini|qwen|copilot|onnx|transformers|mediapipe|better-sqlite|robotjs|sharp|cloudflared)/i.test(relative)&&!/(?:^|\/)(?:react|react-dom|postcss|tailwindcss)(?:@|\/|$)/i.test(relative);
 // The existing native credential-policy module imports this authoritative contract.
 if(['customer-windows-guest-credential-policy.schema.json','host-generation.schema.json'].some(name=>relative==='packages/host-app/schema/'+name))return true;
 if(relative==='scripts/vm/mac/customer-vendor-consumer.schema.json')return true;
 if(relative.startsWith('packages/host-app/src/'))return true;
 if(relative.startsWith('packages/types/'))return true;
 if(relative.startsWith('packages/host-setup-shared/src/'))return /^(contracts|native)\//.test(relative.slice('packages/host-setup-shared/src/'.length));
 if(relative.startsWith('packages/host-app/electron/'))return /^(customer-|local-mac-guest|local-account-key-store)/.test(path.basename(relative))&&!/(?:inference|gemini-worker|host-session|model-transport|guest-claude\.ts|mac-guest-models|windows-guest-models)/.test(relative);
 return false;
}
const physicalInputs=new Set(["packages/host-setup-shared/src/contracts/customer-host-pipeline-command.cjs","packages/pipeline-app/scripts/package-cd-command-log.cjs","packages/pipeline-app/scripts/package-cd-dispatcher.cjs","packages/pipeline-app/scripts/package-cd-storage.cjs","packages/pipeline-app/scripts/package-cd-windows-runner.cjs","packages/pipeline-app/scripts/package-pipeline-definition.cjs","packages/pipeline-app/src/device-pipeline-command-entry.cjs","packages/pipeline-app/src/device-pipeline-command.cjs","packages/pipeline-app/src/device-pipeline-execution-context.cjs","packages/pipeline-app/src/device-pipeline-local-context.schema.json","packages/pipeline-app/src/device-pipeline-local-execution.cjs","packages/pipeline-app/src/device-pipeline-local-execution.schema.json","packages/pipeline-app/src/device-pipeline-repository.cjs","packages/pipeline-app/src/device-pipeline-result.cjs","packages/pipeline-app/src/original-windows-handoff-install-entry.cjs","packages/pipeline-app/src/original-windows-handoff-receipt.cjs","packages/pipeline-app/src/original-windows-launch-context.cjs","packages/pipeline-app/src/original-windows-launch-readiness.cjs","packages/pipeline-app/src/original-windows-pipeline-custody.cjs","packages/pipeline-app/src/original-windows-pipeline-snapshot.cjs","packages/pipeline-app/src/package-cd-report.cjs","packages/pipeline-app/src/physical-pipeline-command-executor.cjs","packages/pipeline-app/src/physical-pipeline-executor.cjs","packages/pipeline-app/src/physical-pipeline-host-worker-entry.cjs","packages/pipeline-app/src/physical-pipeline-host-worker.cjs","packages/pipeline-app/src/pipeline-build-source.cjs","packages/pipeline-app/src/pipeline-build-source.schema.json","packages/pipeline-app/src/pipeline-config.cjs","scripts/deploy/customer-controller-windows-custody.cjs","scripts/deploy/customer-controller-windows-custody.schema.json","scripts/deploy/customer-windows-guest-baseline.schema.json","scripts/deploy/heavy-deploy-lease-disk-admission.cjs","scripts/deploy/native-package-manager.cjs","scripts/deploy/package-cd-windows-native-input-contract.cjs","scripts/deploy/package-cd-windows-native-input.schema.json","scripts/deploy/package-receipt-files.cjs","scripts/deploy/pipeline-build-cache.cjs","scripts/deploy/pipeline-disk-budget.cjs","scripts/deploy/pipeline-host-capacity-sdk.cjs","scripts/deploy/pipeline-storage-paths.cjs","scripts/deploy/pipeline-local-windows-guest.cjs","scripts/deploy/pipeline-original-host-capacity.cjs","scripts/deploy/pipeline-session-environment.cjs","scripts/deploy/pipeline-windows-private.cjs","scripts/deploy/pipeline-windows-runtime-publisher.cjs","scripts/deploy/pipeline-windows-runtime-publisher.schema.json","scripts/dev/create-task-worktree.py","scripts/dev/task-worktree-profile.json"]);
// The physical executor parses the complete frozen definition, including QA.
physicalInputs.add('packages/pipeline-app/src/pipeline-agent-acceptance.schema.json');
function physicalSourceAllowed(relative){return physicalInputs.has(relative)||relative.includes('node_modules/')&&sourceAllowed(relative);}
function browserSourceAllowed(relative){
 if(relative==='packages/host-setup-shared/src/billing/release-policy.json')return true;
 if(['packages/host-app/src/setup-renderer.tsx','packages/types/src/provider-types.ts','packages/types/src/realtime-voice-selection.ts'].includes(relative))return true;
 if(['CustomerWindowsSetupProgress.tsx','CustomerProviderModelSelection.tsx','CustomerSetupFields.tsx','CustomerSetupEntry.tsx','CustomerLocalSetupPage.tsx','ComputerSetupAdvancedSettings.tsx','CustomerProgressRing.tsx','CustomerSetupStateHeader.tsx','CustomerVmResourceSettings.tsx','CustomerVmControls.tsx','customerSetupBridge.ts','customerSetupFailureMessage.ts','customerProviderImages.ts','ProductIntroduction.tsx','product-intro-copy.json','product-intro-assets.ts','subscription-copy.json'].some(name=>relative==='packages/host-setup-shared/src/ui/'+name))return true;
 if(['customer-local-setup-contract.ts','customer-host-console.ts','provider-selection.ts','customer-employee-name.ts','customer-windows-configured-agent.ts','customer-windows-setup-save-failure.ts','customer-guest-app-install-failure.ts','customer-oauth-account.ts','customer-computer-resources.ts','customer-computer-setup.ts'].some(name=>relative==='packages/host-setup-shared/src/contracts/'+name))return true;
 // React's browser renderer and the pure name generator; no Node, Electron or provider runtime.
 return /(?:^|\/)node_modules\/(?:react|react-dom|scheduler|unique-names-generator)\//.test(relative);
}
function managedViewerPolicyInputs(source){
 const policy='packages/host-app/src/managed-viewer-route-policy.ts';
 const frozen=name=>execFileSync('git',['-C',repo,'show',source+':'+name],{stdio:['ignore','pipe','ignore'],maxBuffer:33554432});
 const bytes=frozen(policy),match=/^export const MANAGED_VIEWER_POLICY_INPUT_SHA256 = (\{[\s\S]*?\n\}) as const;$/m.exec(bytes.toString('utf8'));
 if(!match)throw Error('Schema-bound managed viewer policy required');
 const pins=JSON.parse(match[1]),expected=['packages/types/schema/api.openapi.yaml','packages/types/schema/runtime-api.openapi.yaml','packages/types/schema/remote-api.openapi.yaml','scripts/sync/sync-runtime-api.js','scripts/sync/boolean-schema-type.js','scripts/sync/write-file-if-changed.js'];
 if(!pins||Object.keys(pins).sort().join(',')!==expected.slice().sort().join(','))throw Error('Closed managed viewer policy inputs required');
 const inputs=new Map();
 for(const name of expected){const digest=hash(frozen(name));if(pins[name]!==digest)throw Error('Managed viewer policy is stale; regenerate from authoritative schemas');inputs.set(name,digest);}
 const generator='packages/host-app/scripts/generate-managed-viewer-policy.mjs';inputs.set(generator,hash(frozen(generator)));
 return inputs;
}
let compileStage='arguments';
function compiledInputError(reason,source,dependency){const error=Error('Thin controller compiled input denied');error.guardReason=reason;error.guardSource=source;error.guardDependency=dependency;return error;}
function compilationDiagnostic(error){
 for(let depth=0;depth<4&&error?.cause instanceof Error;depth++)error=error.cause;
 const frames=typeof error?.stack==='string'?error.stack.split('\n').slice(1,12):[];
 let queueGuardLine=null;
 for(const frame of frames){const found=/\bat (?:Object\.)?admitCanonicalQueues \([^\r\n]*build-supervision\.cjs:(\d+):\d+\)/.exec(frame);if(found){const line=Number(found[1]);if(Number.isSafeInteger(line)&&line>0&&line<10000)queueGuardLine=line;break;}}
 const sourceName=value=>{
  if(typeof value!=='string'||value.length>2048)return null;
  const relative=(path.isAbsolute(value)?path.relative(repo,value):value).split(path.sep).join('/');
  return relative.length<=512&&/^(?:packages\/|scripts\/|node_modules\/)/.test(relative)&&/^[A-Za-z0-9@./_+()=-]+$/.test(relative)&&!relative.split('/').some(part=>part==='..'||part==='.env')?relative:null;
 };
 const number=value=>Number.isSafeInteger(value)&&value>=0&&value<=1000000?value:null;
 const bundle=Array.isArray(error?.errors)?error.errors.slice(0,8).map(item=>{
  const text=typeof item?.text==='string'?item.text:'';
  const reasons=[['Thin controller source denied','source-admission'],['Canonical compiler input required','input-custody'],['Compiler input differs from frozen Git','frozen-input'],['Compiler input budget exceeded','input-budget'],['Could not resolve','module-resolution'],['No matching export','missing-export'],['Could not read','input-read'],['Expected','syntax'],['Unexpected','syntax'],['Unterminated','syntax']];
  const reason=reasons.find(([prefix])=>text.startsWith(prefix))?.[1]??'bundle';
  const match=/^Could not resolve "([^"\r\n]{1,200})"/.exec(text),specifier=match?.[1];
  const dependency=specifier&&/^(?:@[A-Za-z0-9_-]+\/)?[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(specifier)&&!specifier.split('/').includes('..')?specifier:null;
  const detail=typeof item?.detail?.stack==='string'?item.detail.stack.split('\n').slice(1,8):[];
  const guard=detail.map(frame=>/compile\.cjs:(\d+):\d+\)/.exec(frame)).find(Boolean);
  return {reason,source:sourceName(item?.location?.file),guardSource:['source-admission','input-custody'].includes(reason)?sourceName(item?.detail?.guardSource):null,line:number(item?.location?.line),column:number(item?.location?.column),dependency,compilerGuardLine:guard?number(Number(guard[1])):null};
 }):[];
 const privacyReasons=['email-address','private-key','access-token','credential-url','private-workspace-resource','private-network','developer-profile'];
 const privacyReason=error?.code==='AGLIT_HOST_RELEASE_PRIVACY'?privacyReasons.find(reason=>error.message==='Host release privacy check rejected: '+reason)??null:null;
 const outputLabel=['package.json','controller/main.cjs','controller/setup-preload.cjs','controller/factory-admission.cjs','controller/baseline-admission.cjs','renderer/index.html','renderer/setup.js','renderer/setup.css'].includes(error?.outputLabel)?error.outputLabel:null;
 const guardReason=['external-runtime','runtime-source','input-changed','public-ui-origin'].includes(error?.guardReason)?error.guardReason:null;
 const guardDependency=typeof error?.guardDependency==='string'&&error.guardDependency.length<=200&&/^(?:node:)?(?:@[A-Za-z0-9_-]+\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(error.guardDependency)&&!error.guardDependency.split('/').includes('..')?error.guardDependency:null;
 const compilerGuard=frames.map(frame=>/compile\.cjs:(\d+):\d+\)/.exec(frame)).find(Boolean);
 return {kind:'aglit-host-compile-failure-v1',stage:compileStage,guardReason,privacyReason,outputLabel,guardSource:sourceName(error?.guardSource),guardDependency,compilerGuardLine:compilerGuard?number(Number(compilerGuard[1])):null,errorClass:['ENOENT','EACCES','EPERM','ENOTDIR','EEXIST','AGLIT_HOST_RELEASE_PRIVACY'].includes(error?.code)?error.code:Array.isArray(error?.errors)?'bundle':'guard',queueGuardLine,bundle};
}
async function build(output){
 compileStage='arguments';
 if(process.env.NODE_ENV!=='production'||process.argv.length!==3||!path.isAbsolute(output)||path.resolve(output)!==output||fs.existsSync(output)||
   (!path.relative(controller,output).startsWith('.build'+path.sep+'customer-controller-')&&!require('../../../scripts/deploy/package-output-allocation.cjs').assertControllerOutput(output,repo)))throw Error('New task-local controller output required');
 compileStage='frozen-source';
 const source=git(['rev-parse','HEAD']);if(git(['status','--porcelain','--untracked-files=no']))throw Error('Clean frozen controller source required');
 const nativeVendorSchema=JSON.parse(execFileSync('git',['-C',repo,'show',source+':scripts/vm/mac/customer-vendor-bootstrap.schema.json'],{stdio:['ignore','pipe','ignore']}));
 const consumerVendorSchema=JSON.parse(execFileSync('git',['-C',repo,'show',source+':scripts/vm/mac/customer-vendor-consumer.schema.json'],{stdio:['ignore','pipe','ignore']}));
 const publicVendorSchema={...nativeVendorSchema,$defs:{receipt:nativeVendorSchema.$defs.receipt,nativeManifest:nativeVendorSchema.$defs.nativeManifest}};
 if(JSON.stringify(consumerVendorSchema)!==JSON.stringify(publicVendorSchema))throw Error('Public vendor contract differs from native bootstrap');
 const maintenanceContract=JSON.parse(execFileSync('git',['-C',repo,'show',source+':packages/host-setup-shared/src/contracts/customer-qualification-maintenance.schema.json'],{stdio:['ignore','pipe','ignore']}));
 for(const [platform,name]of [['mac','mac.py'],['win','windows.ps1']])if(hash(execFileSync('git',['-C',repo,'show',source+':scripts/deploy/customer-qualification-maintenance-'+name],{stdio:['ignore','pipe','ignore']}))!==maintenanceContract['x-aglit-maintenance-helper-sources']?.[platform])throw Error('Reviewed maintenance helper source pin differs');
 compileStage='native-queues';
 if(windows)windows.admitCanonicalWindowsQueues(repo);else if(admitCanonicalQueues)admitCanonicalQueues(repo);else throw Error('Native controller build platform required');
 compileStage='viewer-policy';
 const policyInputs=managedViewerPolicyInputs(source);
 compileStage='dependencies';
 const esbuild=own('esbuild');own('yaml');
 const alias={'@aglit-ai/runtime-api/provider/codex-model-catalog':path.join(repo,'packages/runtime-api/provider/codex-model-catalog.cjs'),'@aglit-ai/runtime-api/provider/response-tools':path.join(repo,'packages/runtime-api/provider/response-tools.cjs'),'@aglit-ai/types':path.join(repo,'packages/types/src/provider-types.ts'),bufferutil:path.join(controller,'src/customer-ws-native-disabled.ts'),'utf-8-validate':path.join(controller,'src/customer-ws-native-disabled.ts')};
 // Resolve these public workspace contracts from their authored source. The
 // frozen Host compiler does not depend on a previously generated shared dist.
 Object.assign(alias,{
  '@aglit-ai/host-setup-shared/contracts/account-model-default':path.join(repo,'packages/host-setup-shared/src/contracts/account-model-default.ts'),
  '@aglit-ai/host-setup-shared/contracts/customer-oauth-account':path.join(repo,'packages/host-setup-shared/src/contracts/customer-oauth-account.ts'),
  '@aglit-ai/host-setup-shared/contracts/customer-mac-store-engine':path.join(repo,'packages/host-setup-shared/src/contracts/customer-mac-store-engine.ts'),
  '@aglit-ai/host-setup-shared/oauth-proxy-release':path.join(repo,'packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs'),
 });
 for(const name of ['protobufjs','ws','unique-names-generator']){own(name);alias[name]=path.dirname(fs.realpathSync(require.resolve(name+'/package.json',{paths:[controller]})));}
 const results=[], snapshots=new Map(), snapshotLoads=new Map();
 const compilerCustody=windows?windows.createWindowsCompilerSnapshotSession():null;let created=false,totalInput=0;
 const readSnapshot=async(file,allowed)=>{
  const real=fs.realpathSync(file),relative=path.relative(repo,real).split(path.sep).join('/');
  if(!relative||relative==='..'||relative.startsWith('../')||path.isAbsolute(relative)||!allowed(relative)||relative.includes('/.env'))throw Object.assign(Error('Thin controller source denied'),{guardSource:relative});
  let snapshot=snapshots.get(real);if(!snapshot){let loading=snapshotLoads.get(real);if(!loading){loading=(async()=>{const fd=fs.openSync(real,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),st=fs.fstatSync(fd);
   if(!st.isFile()||st.nlink!==1||(!windows&&(st.uid!==process.getuid?.()||(st.mode&0o022)))||st.size>33554432){fs.closeSync(fd);throw Object.assign(Error('Canonical compiler input required'),{guardSource:relative});}
   try { const bytes=fs.readFileSync(fd);totalInput+=bytes.length;if(totalInput>134217728)throw Error('Compiler input budget exceeded');
    if(compilerCustody){await compilerCustody.admit(real,bytes);if(inputStamp(fs.fstatSync(fd))!==inputStamp(st)||inputStamp(fs.lstatSync(real))!==inputStamp(st))throw Error('Actual held compiler input changed');}
    if(!relative.includes('node_modules/')){const frozen=execFileSync('git',['-C',repo,'show',source+':'+relative],{stdio:['ignore','pipe','ignore'],maxBuffer:33554432});if(!bytes.equals(frozen))throw Error('Compiler input differs from frozen Git');}
    const loaded={fd,st,bytes,relative};snapshots.set(real,loaded);return loaded;
   } catch(error) { fs.closeSync(fd);throw error; }
  })();snapshotLoads.set(real,loading);}snapshot=await loading;}
  return snapshot;
 };
 const snapshotPlugin=allowed=>({name:'frozen-controller-inputs',setup(build){build.onLoad({filter:/\.(?:[cm]?js|tsx?|json|ps1|py|sh)$/},async args=>{const snapshot=await readSnapshot(args.path,allowed),real=fs.realpathSync(args.path);return{contents:snapshot.bytes.toString('utf8'),resolveDir:path.dirname(real),loader:real.endsWith('.py')||real.endsWith('.ps1')||real.endsWith('.sh')?'text':real.endsWith('.json')?'json':real.endsWith('.tsx')?'tsx':real.endsWith('.ts')?'ts':'js'};});}});
 const inputStamp=st=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.mode,st.uid,st.nlink].join(':');
 try{
 let profileAclNative;
 const profileAclSources=['packages/host-app/native/windows-profile-acl.cpp','packages/host-app/scripts/build-windows-profile-acl.cjs',...require('./run-windows-native-compiler.cjs').sourceNames];
 if(windows){
  compileStage='native-profile-acl';
  for(const relative of profileAclSources)await readSnapshot(path.join(repo,relative),name=>profileAclSources.includes(name));
  windows.createPrivateWindowsDirectory(output);created=true;
  const nativeOutput=path.join(output,'native');windows.createPrivateWindowsDirectory(nativeOutput);
  profileAclNative=require('./build-windows-profile-acl.cjs').buildWindowsProfileAcl({root:repo,output:nativeOutput,sourceCommit:source});
 }
 let physical;
 if(windows){
  compileStage='physical-source-bundle';
  physical=await require('../../pipeline-app/src/physical-pipeline-artifacts.cjs').compilePhysicalPipelineArtifacts({repo,esbuild,nodePaths:[path.join(controller,'node_modules')],plugins:[snapshotPlugin(physicalSourceAllowed)],readResource:async relative=>{const file=path.join(repo,relative),real=fs.realpathSync(file);if((windows?real.toLowerCase():real)!==(windows?file.toLowerCase():file))throw Error('Exact canonical physical resource required');return(await readSnapshot(file,physicalSourceAllowed)).bytes;}});
  // Original-only native code remains a PRIVATE operator extension. Only its
  // exact source-bound digests enter the public signed Host artifact.
  assertPublicHostBytes(Buffer.from(JSON.stringify(physical.files.map(({path,bytes,sha256})=>({path,bytes:bytes.length,sha256})))));
 }
 compileStage='node-bundle';
  results.push(await esbuild.build({entryPoints:{main:path.join(controller,'src/main.ts'),'setup-preload':path.join(controller,'src/preload.ts'),'factory-admission':path.join(controller,'src/factory-admission.ts'),'baseline-admission':path.join(controller,'src/baseline-admission.ts')},
   define:{__AGLIT_SOURCE_HOST_UI__:'false',__AGLIT_WINDOWS_PROFILE_ACL_NATIVE__:profileAclNative?JSON.stringify(profileAclNative):'undefined',__AGLIT_PHYSICAL_PIPELINE_RESOURCES__:physical?JSON.stringify({version:1,files:physical.files.map(({path,bytes,sha256})=>({path,bytes:bytes.length,sha256}))}):'undefined'},
   outdir:path.join(output,'app/controller'),outExtension:{'.js':'.cjs'},alias,bundle:true,write:false,metafile:true,platform:'node',target:'node20',format:'cjs',minify:true,sourcemap:false,logLevel:'silent',plugins:[snapshotPlugin(sourceAllowed)],external:['electron','original-fs']}));
 compileStage='browser-bundle';
  for(const name of ['react','react-dom']){own(name);}
  const browserAlias={'@aglit-ai/types':alias['@aglit-ai/types']};
  for(const name of ['react','react-dom','unique-names-generator'])browserAlias[name]=path.dirname(fs.realpathSync(require.resolve(name+'/package.json',{paths:[controller]})));
  results.push(await esbuild.build({entryPoints:{setup:path.join(controller,'src/setup-renderer.tsx')},
   outdir:path.join(output,'app/renderer'),alias:browserAlias,bundle:true,write:false,metafile:true,platform:'browser',target:'es2022',format:'iife',jsx:'automatic',define:{__AGLIT_SOURCE_HOST_UI__:'false','process.env.NODE_ENV':'"production"'},minify:true,sourcemap:false,logLevel:'silent',plugins:[snapshotPlugin(browserSourceAllowed)]}));
 compileStage='compiled-inputs';
  const inputs=new Map(policyInputs);
  if(profileAclNative)for(const relative of profileAclSources){const snapshot=snapshots.get(fs.realpathSync(path.join(repo,relative)));if(!snapshot)throw Error('Held native profile verifier source required');inputs.set(relative,hash(snapshot.bytes));}
  inputs.set('scripts/vm/mac/customer-vendor-bootstrap.schema.json',hash(execFileSync('git',['-C',repo,'show',source+':scripts/vm/mac/customer-vendor-bootstrap.schema.json'],{stdio:['ignore','pipe','ignore']})));
  for(const [index,result] of results.entries()){const allowed=index===0?sourceAllowed:browserSourceAllowed;
   for(const out of Object.values(result.metafile.outputs))for(const item of out.imports)if(item.external&&(index!==0||!['electron','original-fs',...builtinModules,...builtinModules.map(x=>'node:'+x)].includes(item.path)))throw compiledInputError('external-runtime',null,item.path);
   for(const [name,entry] of Object.entries(result.metafile.inputs)){
    // esbuild records this compiler-owned metadata literal as a zero-byte virtual input.
    // Its complete executable source and resource digests are verified below.
    if(index===0&&physical&&name==='<define:__AGLIT_PHYSICAL_PIPELINE_RESOURCES__>'&&Object.keys(entry).sort().join(',')==='bytes,imports'&&entry.bytes===0&&Array.isArray(entry.imports)&&entry.imports.length===0)continue;
    if(index===0&&profileAclNative&&name==='<define:__AGLIT_WINDOWS_PROFILE_ACL_NATIVE__>'&&Object.keys(entry).sort().join(',')==='bytes,imports'&&entry.bytes===0&&Array.isArray(entry.imports)&&entry.imports.length===0)continue;
    const real=fs.realpathSync(path.resolve(name)),relative=path.relative(repo,real).split(path.sep).join('/');
    if(!relative||relative==='..'||relative.startsWith('../')||path.isAbsolute(relative)||!allowed(relative)||relative.includes('/.env')||/\.(node|map|swift|c|dylib|exe)$/.test(relative))throw compiledInputError('runtime-source',relative);
    const snapshot=snapshots.get(real);if(!snapshot||inputStamp(fs.fstatSync(snapshot.fd))!==inputStamp(snapshot.st)||inputStamp(fs.lstatSync(real))!==inputStamp(snapshot.st))throw compiledInputError('input-changed',relative);if(compilerCustody){await compilerCustody.admit(real,snapshot.bytes);if(inputStamp(fs.fstatSync(snapshot.fd))!==inputStamp(snapshot.st)||inputStamp(fs.lstatSync(real))!==inputStamp(snapshot.st))throw Error('Actual held compiler input changed');}inputs.set(relative,hash(snapshot.bytes));}}
  if(physical){
   for(const name of physical.inputs){const real=fs.realpathSync(path.resolve(repo,name)),relative=path.relative(repo,real).split(path.sep).join('/'),snapshot=snapshots.get(real);
    if(!physicalSourceAllowed(relative)||!snapshot||inputStamp(fs.fstatSync(snapshot.fd))!==inputStamp(snapshot.st)||inputStamp(fs.lstatSync(real))!==inputStamp(snapshot.st))throw Error('Frozen physical compiler input changed');
    if(compilerCustody)await compilerCustody.admit(real,snapshot.bytes);inputs.set(relative,hash(snapshot.bytes));
   }
   for(const name of ['packages/pipeline-app/src/physical-pipeline-artifacts.cjs','packages/pipeline-app/package.json'])inputs.set(name,hash(execFileSync('git',['-C',repo,'show',source+':'+name],{stdio:['ignore','pipe','ignore'],maxBuffer:33554432})));
  }
  for(const name of ['packages/host-app/scripts/compile.cjs','packages/host-app/scripts/build.cjs','scripts/deploy/customer-controller-package.cjs','scripts/deploy/host-release-privacy.cjs','scripts/deploy/release-timings.cjs','scripts/deploy/customer-controller-package.schema.json','pnpm-lock.yaml','packages/host-app/package.json','packages/host-setup-shared/package.json',...(windows?['scripts/deploy/package-release-inputs.cjs','scripts/deploy/customer-controller-windows-custody.cjs','scripts/deploy/customer-controller-windows-custody.schema.json']:[])])inputs.set(name,hash(execFileSync('git',['-C',repo,'show',source+':'+name],{stdio:['ignore','pipe','ignore'],maxBuffer:33554432})));
  const consoleSource=snapshots.get(path.join(repo,'packages/host-setup-shared/src/contracts/customer-host-console.ts'))?.bytes.toString('utf8');
  const publicOrigin=/export const CUSTOMER_HOST_PUBLIC_CONSOLE_ORIGIN = '(https:\/\/[a-z0-9.-]+)' as const;/.exec(consoleSource??'')?.[1];
  const setupPath=/export const CUSTOMER_HOST_SETUP_PATH = '(\/[a-z0-9/-]+)' as const;/.exec(consoleSource??'')?.[1];
  if(!publicOrigin||!setupPath)throw compiledInputError('public-ui-origin','packages/host-setup-shared/src/contracts/customer-host-console.ts');
 compileStage='browser-styles';
  const styleNames=['packages/host-app/src/setup.css','packages/host-setup-shared/src/ui/product-introduction.css'];
  const stylePath=path.join(repo,styleNames[0]);
  for(const styleName of styleNames){
  const heldStylePath=path.join(repo,styleName),styleFd=fs.openSync(heldStylePath,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
   const st=fs.fstatSync(styleFd);if(!st.isFile()||st.nlink!==1||(!windows&&(st.uid!==process.getuid?.()||st.mode&0o022))||st.size<1||st.size>65536)throw Error('Canonical compiler input required');
   const bytes=fs.readFileSync(styleFd);if(!bytes.equals(execFileSync('git',['-C',repo,'show',source+':'+styleName],{stdio:['ignore','pipe','ignore'],maxBuffer:65536}))||inputStamp(fs.fstatSync(styleFd))!==inputStamp(st)||inputStamp(fs.lstatSync(heldStylePath))!==inputStamp(st))throw Error('Compiler input differs from frozen Git');
   if(compilerCustody)await compilerCustody.admit(heldStylePath,bytes);
   snapshots.set(heldStylePath,{fd:styleFd,st,bytes,relative:styleName});inputs.set(styleName,hash(bytes));
  }catch(error){fs.closeSync(styleFd);throw error;}
  }
  const tailwind=own('tailwindcss'),tailwindRequire=createRequire(require.resolve('tailwindcss/package.json',{paths:[controller]}));
  const content=Object.keys(results[1].metafile.inputs).map(name=>{const snapshot=snapshots.get(fs.realpathSync(path.resolve(name)));return snapshot&&!snapshot.relative.includes('node_modules/')?{raw:snapshot.bytes.toString('utf8'),extension:'tsx'}:null;}).filter(Boolean);
  const css=(await tailwindRequire('postcss')([tailwind({content,theme:{extend:{}},plugins:[]})]).process(styleNames.map(name=>snapshots.get(path.join(repo,name)).bytes.toString('utf8')).join('\n'),{from:stylePath,map:false})).css;
  const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aglit Mini Computer</title><link rel="stylesheet" href="/setup.css"><script defer src="/setup.js"></script></head><body><div id="root"></div><noscript>Open the installed Aglit app to finish setup.</noscript></body></html>';
 compileStage='native-input-close';
  if(compilerCustody)await compilerCustody.close();
 compileStage='output';
  if(git(['rev-parse','HEAD'])!==source||git(['status','--porcelain','--untracked-files=no']))throw Error('Frozen source changed during controller compile');
  for(const [file,snapshot]of snapshots)if(inputStamp(fs.fstatSync(snapshot.fd))!==inputStamp(snapshot.st)||inputStamp(fs.lstatSync(file))!==inputStamp(snapshot.st))throw Error('Actual held compiler input changed');
  if(windows)assertReleaseInputCoverage(releaseInputs('host-app','win',relative=>JSON.parse(fs.readFileSync(path.join(repo,relative),'utf8'))),[...inputs.keys()].filter(name=>!name.split('/').includes('node_modules')));
  if(!created){if(windows)windows.createPrivateWindowsDirectory(output);else fs.mkdirSync(output,{mode:0o700});created=true;}const app=path.join(output,'app');
  if(windows){for(const directory of [app,path.join(app,'controller'),path.join(app,'renderer')])windows.createPrivateWindowsDirectory(directory);}else fs.mkdirSync(app,{mode:0o700});
  for(const result of results)for(const file of result.outputFiles){try{assertPublicHostBytes(Buffer.from(file.contents));if(windows)windows.admitWindowsDirectory(path.dirname(file.path),true);else fs.mkdirSync(path.dirname(file.path),{recursive:true,mode:0o700});fs.writeFileSync(file.path,file.contents,{flag:'wx',mode:0o400});}catch(error){error.outputLabel=path.relative(app,file.path).split(path.sep).join('/');throw error;}}
  fs.mkdirSync(path.join(app,'renderer'),{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(app,'renderer/setup.css'),css,{flag:'wx',mode:0o400});
  fs.writeFileSync(path.join(app,'renderer/index.html'),html,{flag:'wx',mode:0o400});
  const version=process.env.AGLIT_PACKAGE_RELEASE_VERSION||JSON.parse(fs.readFileSync(path.join(controller,'package.json'))).version;if(typeof version!=='string'||!/^\d+\.\d+\.\d+$/.test(version)||version.split('.').some(part=>Number(part)>65535))throw Error('Native host release version required');
  fs.writeFileSync(path.join(app,'package.json'),JSON.stringify({name:'aglit-host-app',version,main:'controller/main.cjs',private:true,dependencies:{}},null,2),{flag:'wx',mode:0o400});
  const paths=require('../../../scripts/deploy/customer-controller-package.schema.json').properties.files.items.properties.path.enum;
  compileStage='privacy';
  const manifest=parse({kind:'aglit-customer-controller-build-v1',sourceCommit:source,version,...(profileAclNative?{windowsProfileAcl:profileAclNative}:{}),files:paths.map(name=>{const bytes=fs.readFileSync(path.join(app,name));assertPublicHostBytes(bytes);return{path:name,bytes:bytes.length,sha256:hash(bytes)};}),sourceInputs:[...inputs].sort((a,b)=>a[0].localeCompare(b[0])).map(([path,sha256])=>({path,sha256}))});
  fs.writeFileSync(path.join(output,'customer-controller-build.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o400});
  return {manifest:path.join(output,'customer-controller-build.json'),sourceCommit:source,files:manifest.files.length,bytes:manifest.files.reduce((n,r)=>n+r.bytes,0),signed:false};
 }catch(error){if(created)throw new Error('Controller build did not finish; exact task output retained for inspection',{cause:error});throw error;}finally{try{await Promise.allSettled(snapshotLoads.values());if(compilerCustody)await compilerCustody.close();}finally{for(const snapshot of snapshots.values())fs.closeSync(snapshot.fd);esbuild.stop();}}
}
module.exports={build,sourceAllowed,physicalSourceAllowed,browserSourceAllowed,managedViewerPolicyInputs};if(require.main===module)void measure('compile',()=>build(process.argv[2])).then(value=>console.log(JSON.stringify(value))).catch(error=>{console.error(JSON.stringify(compilationDiagnostic(error)));console.error('Thin controller compilation denied');process.exitCode=1;});
