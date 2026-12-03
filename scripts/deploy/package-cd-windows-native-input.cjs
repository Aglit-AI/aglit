'use strict';
const {parse}=require('./package-cd-windows-native-input-contract.cjs');
// Private build inputs select actual public bytes, never publication authority.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const schema=require('./package-cd-windows-native-input.schema.json');
const files=require('./package-receipt-files.cjs');
const fail=()=>{throw Error('Frozen Windows package inputs or local build policy changed');};
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const signerNames=['CSC_LINK','WIN_CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD','WIN_CERT_SUBJECT','WIN_CERT_SHA1','WIN_CERTIFICATE_SUBJECT','WIN_CERTIFICATE_SHA1','AGLIT_WIN_CERT_SUBJECT','AGLIT_WIN_CERT_SHA1','AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT','AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT'];
const artifactSigningNames=require('../../packages/desktop-app/scripts/utils/windows-artifact-signing.cjs').NAMES;
signerNames.push(...Object.values(artifactSigningNames));
function environment(base,admission){
 if(admission.policy==='unsigned-build-only'&&signerNames.some(k=>Boolean(base[k])))fail();
 if(['AGLIT_CUSTOMER_WINDOWS_ALLOW_UNSIGNED_MANAGED','AGLIT_MANAGED_PLAIN_FILES','AGLIT_DESKTOP_DIST_SOURCE','SKIP_CODE_SIGNING'].some(k=>Boolean(base[k])))fail();
 const env={...base};for(const k of Object.keys(env))if(k.startsWith('AGLIT_CUSTOMER_')||['AGLIT_GITHUB_WINDOWS_SIGNING_POLICY','AGLIT_DESKTOP_WINDOWS_VM_NATIVE_INPUT','AGLIT_DESKTOP_WINDOWS_VM_NATIVE_INPUT_SHA256','APPLE_NOTARY_PROFILE','CSC_NAME','NODE_OPTIONS','NODE_PATH',...Object.values(artifactSigningNames)].includes(k))delete env[k];
 return {...env,...admission.environment,AGLIT_GITHUB_WINDOWS_SIGNING_POLICY:admission.policy,AGLIT_LOW_RESOURCE_NICE:'19'};
}
// A completed staging build keeps its original input seal when separately reviewed
// publication tooling changes. Fresh builds still pass begin()'s clean-source gate.
function admitInputSource(sourceRoot,source,packageName,identity,policy){
 const receipts=require('./package-build-receipt.cjs');
 try{if(receipts.sourceHead(sourceRoot)!==source)fail();return null;}
 catch(error){if(error?.message!=='Package source changed; tracked files must remain clean')throw error;}
 if(packageName!=='desktop-app'||sourceRoot!==path.resolve(__dirname,'../..')||
    process.env.AGLIT_STAGING_QUALIFICATION_COMMIT!==source||!['refs/heads/dev-swarm','refs/heads/master','refs/heads/dev'].includes(process.env.AGLIT_STAGING_QUALIFICATION_REF))fail();
 const selected=receipts.stateFile(sourceRoot,packageName),held=files.read(selected);if(!held)fail();
 const built=JSON.parse(held.bytes);receipts.validateBuild(built,packageName,'win');
 if(built.source!==source||built.windowsSigningPolicy!==policy||
    JSON.stringify(built.aglitDesktopEnvironment)!==JSON.stringify(receipts.selectedEnvironment(packageName)))fail();
 verifyBuild({sourceRoot,source,packageName,buildReceiptPath:selected,identity});
 const publication=require('./npm-desktop-runtime-release.cjs'),selection=publication.stagingSelection(source);
 if((selection.value.sourceRef===undefined?'refs/heads/dev':selection.value.sourceRef)!==process.env.AGLIT_STAGING_QUALIFICATION_REF)fail();
 selection.assertUnchanged();
 const sourceUnchanged=publication.capturePublicationSource(sourceRoot,source,sourceRoot,true,false);
 const assert=()=>{files.unchanged(selected,held);verifyBuild({sourceRoot,source,packageName,buildReceiptPath:selected,identity});selection.assertUnchanged();sourceUnchanged();};
 assert();return assert;
}
async function admit({sourceRoot,source,packageName,toolPackage=packageName,selector=process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT}){
 if(process.platform!=='win32'||process.arch!=='x64'||!['desktop-app','host-app'].includes(packageName)||
  ![packageName,'desktop-app',...(packageName==='host-app'?['desktop-store-controller']:[])].includes(toolPackage)||typeof selector!=='string'||!path.isAbsolute(selector)||path.resolve(selector)!==selector)fail();
 const original=files.read(selector);if(!original)fail();const value=parse(original.bytes);
 if(value.package!==packageName||typeof source!=='string'||!/^[a-f0-9]{40}$/.test(source)||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined&&process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==source)fail();
 const sourceUnchanged=admitInputSource(sourceRoot,source,packageName,original.sha256,value.windowsSigningPolicy);
 const custody=require('./customer-controller-windows-custody.cjs');
 const inputs=Object.entries(value.inputs),proofs=inputs.length?custody.admitWindowsArtifactFiles(inputs.map(([,pin])=>pin.path)):[];
 for(let i=0;i<inputs.length;i++)if(proofs[i].sha256!==inputs[i][1].sha256)fail();
 if(packageName==='host-app'){
  const transport=require('../../packages/host-setup-shared/src/contracts/customer-windows-host-transport.json').node;
  const transportPin=value.inputs.AGLIT_CUSTOMER_WINDOWS_TRANSPORT_NODE,transportProof=proofs[inputs.findIndex(([name])=>name==='AGLIT_CUSTOMER_WINDOWS_TRANSPORT_NODE')];
  if(transportPin.sha256!==transport.sha256||transportProof.bytes!==transport.bytes)fail();
  require('./customer-windows-codex-resource.cjs').admit({root:sourceRoot,source,file:value.inputs.AGLIT_CUSTOMER_WINDOWS_CODEX_MSIX.path});
  const baselinePin=value.inputs.AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST,baselineBytes=custody.heldBytes(baselinePin.path,16777216);if(hash(baselineBytes)!==baselinePin.sha256)fail();const baseline=JSON.parse(baselineBytes);
  require('./package-customer-mac.cjs').validate(require('./customer-windows-guest-archive.schema.json'),baseline);
  const archive=value.inputs.AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE,index=inputs.findIndex(([name])=>name==='AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE');
  if(archive.sha256!==baseline.sha256||proofs[index].bytes!==baseline.bytes)fail();
  const enginePin=value.inputs.AGLIT_CUSTOMER_WINDOWS_OPENVMM_ASSETS,engineBytes=custody.heldBytes(enginePin.path,16384);
  if(hash(engineBytes)!==enginePin.sha256)fail();
  const {windowsNativeBuildRequire}=require('../../packages/desktop-app/scripts/windows-native-build-require.cjs');
  const own=windowsNativeBuildRequire(sourceRoot,toolPackage);
  const desktop=toolPackage==='desktop-app'?own:windowsNativeBuildRequire(sourceRoot);
  const descriptor=JSON.parse(engineBytes),validate=new(own('ajv/dist/2020').default)({strict:true}).compile(desktop('./schema/windows-openvmm-assets.schema.json'));
  if(!validate(descriptor))fail();
  const upstream=desktop('./scripts/windows-openvmm-pins.cjs');
  if(descriptor.engineSourceCommit!==upstream.engineSourceCommit)fail();
  if(descriptor.files.notices.bytes!==upstream.notices.bytes||descriptor.files.notices.sha256!==upstream.notices.sha256)fail();
  for(const [name,pin] of Object.entries(upstream.files))if(descriptor.files[name].sha256!==pin.sha256)fail();
  const resources=Object.values(descriptor.files),resourceProofs=custody.admitWindowsArtifactFiles(resources.map(row=>path.join(path.dirname(enginePin.path),row.path)));
  for(let i=0;i<resources.length;i++)if(resourceProofs[i].sha256!==resources[i].sha256||resourceProofs[i].bytes!==resources[i].bytes)fail();
  // This admits an existing genuine v2 baseline. It never invents its URL,
  // public signing policy, privacy result, native publisher or VM qualification.
 }
 files.unchanged(selector,original);sourceUnchanged?.();
 const env=Object.fromEntries(inputs.map(([key,pin])=>[key,pin.path]));
 if(value.inputs.AGLIT_DESKTOP_WINDOWS_VM_NATIVE_INPUT)
  env.AGLIT_DESKTOP_WINDOWS_VM_NATIVE_INPUT_SHA256=value.inputs.AGLIT_DESKTOP_WINDOWS_VM_NATIVE_INPUT.sha256;
 // Only the runner's native input selects Artifact Signing; its secret is read at signing time.
 if(value.artifactSigning)for(const [key,name] of Object.entries(artifactSigningNames))if(value.artifactSigning[key]!==undefined)env[name]=value.artifactSigning[key];
 if(value.publisher)Object.assign(env,{WIN_CERT_SHA1:value.publisher.certificateThumbprint,AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT:value.publisher.subject,AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT:value.publisher.certificateThumbprint});
 return {identity:original.sha256,policy:value.windowsSigningPolicy,environment:env,async verify(){sourceUnchanged?.();const current=await admit({sourceRoot,source,packageName,toolPackage,selector});if(current.identity!==original.sha256)fail();sourceUnchanged?.();}};
}
function binding({sourceRoot,source,packageName,buildReceiptPath,identity}){
 if(path.dirname(buildReceiptPath)!==path.join(sourceRoot,'.deploy-state')||![undefined,...(packageName==='desktop-app'?['dev','staging'].map(name=>require('../../packages/desktop-app/shared/desktop-environment.cjs').descriptor(name)):[])].some(environment=>require('./package-build-receipt.cjs').isStateFile(buildReceiptPath,sourceRoot,packageName,source,environment))||!/^[a-f0-9]{64}$/.test(identity))fail();
 const original=files.read(buildReceiptPath);if(!original)fail();
 const built=JSON.parse(original.bytes);require('./package-build-receipt.cjs').validateBuild(built,packageName,'win');if(built.source!==source||!require('./package-build-receipt.cjs').isStateFile(buildReceiptPath,sourceRoot,packageName,source,built.aglitDesktopEnvironment))fail();
 return{file:path.join(path.dirname(buildReceiptPath),'windows-native-inputs-'+original.sha256+'.json'),bytes:Buffer.from(JSON.stringify({kind:schema.$defs.buildBinding.properties.kind.const,package:packageName,sourceCommit:source,buildReceiptSha256:original.sha256,nativeBuildInputSha256:identity})+'\n')};
}
function sealBuild(options){const value=binding(options);files.exclusive(value.file,value.bytes);}
function verifyBuild(options){const value=binding(options),original=files.read(value.file);if(!original||!original.bytes.equals(value.bytes))fail();}
module.exports={parse,admit,environment,sealBuild,verifyBuild};
