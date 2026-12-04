'use strict';
// Pure public input parsing; no native artifact or signing admission authority.
const path=require('node:path');
const schema=require('./package-cd-windows-native-input.schema.json');
const fail=()=>{throw Error('Frozen Windows package inputs or local build policy changed');};
function parseWindowsPublisher(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='certificateThumbprint,subject'||
   typeof value.subject!=='string'||value.subject.length>1024||!/(?:^|,\s*)CN=Aglit AI(?:,|$)/.test(value.subject)||/[\r\n\0]/.test(value.subject)||
   typeof value.certificateThumbprint!=='string'||!/^[A-F0-9]{40}$/.test(value.certificateThumbprint))throw Error('Exact public Windows publisher pin required');
 return value;
}
function parseArtifactSigning(value,packageName){
 if(packageName!=='desktop-app')fail();
 object(value,['endpoint','accountName','certificateProfileName'],['endpoint','accountName','certificateProfileName','publisherSubject','publisherProfileEku','credentialTarget','azurePowerShellPrincipal']);
 return require('../../packages/desktop-app/scripts/utils/windows-artifact-signing.cjs').parseSettings(value);
}
function object(value,required,allowed=required){if(!value||typeof value!=='object'||Array.isArray(value)||required.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!allowed.includes(k)))fail();}
function parse(raw){
 const text=raw.toString('utf8'),stack=[],tokens=text.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]/g)||[];if(!Buffer.from(text).equals(raw))fail();
 for(let i=0;i<tokens.length;i++){const t=tokens[i];if(t==='{')stack.push(new Set());else if(t==='[')stack.push(null);else if(t==='}'||t===']')stack.pop();else if(t.startsWith('"')&&tokens[i+1]===':'){const key=JSON.parse(t),keys=stack[stack.length-1];if(!keys||keys.has(key))fail();keys.add(key);}}
 const v=JSON.parse(text);object(v,schema.required,Object.keys(schema.properties));
 if(v.kind!==schema.properties.kind.const||!schema.properties.package.enum.includes(v.package)||!schema.properties.windowsSigningPolicy.enum.includes(v.windowsSigningPolicy))fail();
 const required=[...(v.package==='host-app'?['AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE','AGLIT_CUSTOMER_WINDOWS_OPENVMM_ASSETS','AGLIT_CUSTOMER_WINDOWS_CODEX_MSIX','AGLIT_CUSTOMER_WINDOWS_TRANSPORT_NODE']:[])];
 const desktopVmInput='AGLIT_DESKTOP_WINDOWS_VM_NATIVE_INPUT';
 // Unsigned builds can carry the pinned payload. Only Artifact Signing can make it launchable.
 const allowed=v.package==='desktop-app'&&(v.windowsSigningPolicy!=='signed'||v.artifactSigning)?[desktopVmInput]:required;
 object(v.inputs,required,allowed);const seen=new Set();
 for(const pin of Object.values(v.inputs)){object(pin,['path','sha256']);if(typeof pin.path!=='string'||pin.path.length>4096||!/^[A-Za-z]:\\/.test(pin.path)||/[\x00-\x1f\x7f]/.test(pin.path)||path.win32.resolve(pin.path).toLowerCase()!==pin.path.toLowerCase()||typeof pin.sha256!=='string'||!/^[a-f0-9]{64}$/.test(pin.sha256)||seen.has(pin.path.toLowerCase()))fail();seen.add(pin.path.toLowerCase());}
 if(v.windowsSigningPolicy==='signed'){
  // Exactly one signer: a certificate-store thumbprint pin, or Artifact Signing
  // (whose short-lived certificates rotate, so it pins the publisher, not a thumbprint).
  if(Object.hasOwn(v,'publisher')===Object.hasOwn(v,'artifactSigning'))fail();
  if(v.publisher)parseWindowsPublisher(v.publisher);else parseArtifactSigning(v.artifactSigning,v.package);
 }else if(Object.hasOwn(v,'publisher')||Object.hasOwn(v,'artifactSigning'))fail();
 return v;
}

module.exports={parse,parseWindowsPublisher,parseArtifactSigning};
