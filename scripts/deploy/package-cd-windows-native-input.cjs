'use strict';
// Private build inputs select actual public bytes, never publication authority.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const schema=require('./package-cd-windows-native-input.schema.json');
const files=require('./package-receipt-files.cjs');
const fail=()=>{throw Error('Frozen Windows package inputs or local build policy changed');};
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function object(value,required,allowed=required){if(!value||typeof value!=='object'||Array.isArray(value)||required.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!allowed.includes(k)))fail();}
function parse(raw){
 const text=raw.toString('utf8'),stack=[],tokens=text.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]/g)||[];if(!Buffer.from(text).equals(raw))fail();
 for(let i=0;i<tokens.length;i++){const t=tokens[i];if(t==='{')stack.push(new Set());else if(t==='[')stack.push(null);else if(t==='}'||t===']')stack.pop();else if(t.startsWith('"')&&tokens[i+1]===':'){const key=JSON.parse(t),keys=stack[stack.length-1];if(!keys||keys.has(key))fail();keys.add(key);}}
 const v=JSON.parse(text);object(v,schema.required,Object.keys(schema.properties));
 if(v.kind!==schema.properties.kind.const||!schema.properties.package.enum.includes(v.package)||!schema.properties.windowsSigningPolicy.enum.includes(v.windowsSigningPolicy))fail();
 const required=['AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS',...(v.package==='host-app'?['AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE']:[])];
 object(v.inputs,required);const seen=new Set();
 for(const pin of Object.values(v.inputs)){object(pin,['path','sha256']);if(typeof pin.path!=='string'||pin.path.length>4096||!/^[A-Za-z]:\\/.test(pin.path)||/[\x00-\x1f\x7f]/.test(pin.path)||path.win32.resolve(pin.path).toLowerCase()!==pin.path.toLowerCase()||typeof pin.sha256!=='string'||!/^[a-f0-9]{64}$/.test(pin.sha256)||seen.has(pin.path.toLowerCase()))fail();seen.add(pin.path.toLowerCase());}
 if(v.windowsSigningPolicy==='signed')require('./customer-windows-signature.cjs').parseWindowsPublisher(v.publisher);
 else if(Object.hasOwn(v,'publisher'))fail();
 return v;
}
const signerNames=['CSC_LINK','WIN_CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD','GCP_KMS_KEY_URI','GCP_SIGNING_CERT_PATH','WIN_CERT_SUBJECT','WIN_CERT_SHA1','WIN_CERTIFICATE_SUBJECT','WIN_CERTIFICATE_SHA1','AGLIT_WIN_CERT_SUBJECT','AGLIT_WIN_CERT_SHA1','AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT','AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT'];
function environment(base,admission){
 if(admission.policy==='unsigned-build-only'&&signerNames.some(k=>Boolean(base[k])))fail();
 if(['AGLIT_CUSTOMER_WINDOWS_ALLOW_UNSIGNED_MANAGED','AGLIT_MANAGED_PLAIN_FILES','AGLIT_DESKTOP_DIST_SOURCE','SKIP_CODE_SIGNING'].some(k=>Boolean(base[k])))fail();
 const env={...base};for(const k of Object.keys(env))if(k.startsWith('AGLIT_CUSTOMER_')||['AGLIT_GITHUB_WINDOWS_SIGNING_POLICY','APPLE_NOTARY_PROFILE','CSC_NAME','NODE_OPTIONS','NODE_PATH'].includes(k))delete env[k];
 return {...env,...admission.environment,AGLIT_GITHUB_WINDOWS_SIGNING_POLICY:admission.policy,AGLIT_LOW_RESOURCE_NICE:'19'};
}
async function admit({sourceRoot,source,packageName,selector=process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT}){
 if(process.platform!=='win32'||process.arch!=='x64'||!['desktop-app','host-app'].includes(packageName)||typeof selector!=='string'||!path.isAbsolute(selector)||path.resolve(selector)!==selector)fail();
 const original=files.read(selector);if(!original)fail();const value=parse(original.bytes);
 if(value.package!==packageName||typeof source!=='string'||!/^[a-f0-9]{40}$/.test(source)||require('./package-build-receipt.cjs').sourceHead(sourceRoot)!==source||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined&&process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==source)fail();
 const custody=require('./customer-controller-windows-custody.cjs');
 const inputs=Object.entries(value.inputs),proofs=custody.admitWindowsArtifactFiles(inputs.map(([,pin])=>pin.path));
 for(let i=0;i<inputs.length;i++)if(proofs[i].sha256!==inputs[i][1].sha256)fail();
 const fleet=value.inputs.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS,fleetBytes=custody.heldBytes(fleet.path,262144);
 const registry=path.join(require('./pipeline-package-root.cjs').pipelinePackageRoot(sourceRoot),'data/managed-device-registry.json');
 if(hash(fleetBytes)!==fleet.sha256||!fleetBytes.equals(require('./customer-guest-public-fleet.cjs').derivePublicFleetExclusions(custody.heldBytes(registry,1048576))))fail();
 if(packageName==='host-app'){
  const baselinePin=value.inputs.AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST,baselineBytes=custody.heldBytes(baselinePin.path,16777216);if(hash(baselineBytes)!==baselinePin.sha256)fail();const baseline=JSON.parse(baselineBytes);
  require('./package-customer-mac.cjs').validate(require('./customer-windows-guest-archive.schema.json'),baseline);
  const archive=value.inputs.AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE,index=inputs.findIndex(([name])=>name==='AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE');
  if(archive.sha256!==baseline.sha256||proofs[index].bytes!==baseline.bytes)fail();
  // This admits an existing genuine v2 baseline. It never invents its URL,
  // public signing policy, privacy result, native publisher or VM qualification.
 }
 files.unchanged(selector,original);
 const env=Object.fromEntries(inputs.map(([key,pin])=>[key,pin.path]));env.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS_SHA256=fleet.sha256;
 if(value.publisher)Object.assign(env,{WIN_CERT_SHA1:value.publisher.certificateThumbprint,AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT:value.publisher.subject,AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT:value.publisher.certificateThumbprint});
 return {identity:original.sha256,policy:value.windowsSigningPolicy,environment:env,async verify(){const current=await admit({sourceRoot,source,packageName,selector});if(current.identity!==original.sha256)fail();}};
}
function binding({sourceRoot,source,packageName,buildReceiptPath,identity}){
 if(buildReceiptPath!==path.join(sourceRoot,'.deploy-state',packageName+'-package.json')||!/^[a-f0-9]{64}$/.test(identity))fail();
 const original=files.read(buildReceiptPath);if(!original)fail();
 const built=JSON.parse(original.bytes);require('./package-build-receipt.cjs').validateBuild(built,packageName,'win');if(built.source!==source)fail();
 return{file:path.join(path.dirname(buildReceiptPath),'windows-native-inputs-'+original.sha256+'.json'),bytes:Buffer.from(JSON.stringify({kind:schema.$defs.buildBinding.properties.kind.const,package:packageName,sourceCommit:source,buildReceiptSha256:original.sha256,nativeBuildInputSha256:identity})+'\n')};
}
function sealBuild(options){const value=binding(options);files.exclusive(value.file,value.bytes);}
function verifyBuild(options){const value=binding(options),original=files.read(value.file);if(!original||!original.bytes.equals(value.bytes))fail();}
module.exports={parse,admit,environment,sealBuild,verifyBuild};
