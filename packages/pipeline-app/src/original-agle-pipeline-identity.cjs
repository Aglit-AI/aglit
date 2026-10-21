'use strict';
const path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const registry=require('../data/managed-device-registry.json');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
// Public SPKI identity only. Packaged apps load the existing private key-bound
// runtime profile; the employee registry itself is never shipped in an archive.
const originalPublicKeyFingerprint='f4dc9512bdf3073587e6a932e27072316910847aff34c672cd60f075add023e2';
function assertOriginalAglePipelineIdentity(){
 if(process.platform!=='darwin'||typeof process.getuid!=='function'||process.getuid()!==501)throw Error('Original Limited Agle user required');
 const device=registry.filter(value=>value.deviceId==='6274c588cc041450');
 if(device.length!==1||device[0].platform!=='mac'||(Object.hasOwn(device[0],'dns')&&device[0].dns!=='agle.tailnet.ts.net')||(Object.hasOwn(device[0],'rolloutHostDns')&&device[0].rolloutHostDns!=='allens-macbook-pro.tailnet.ts.net')||device[0].remoteAccess?.ownerEmail!=='allen@aglit.ai'||device[0].remoteAccess?.companyId!=='aglit.ai')throw Error('Code-owned original Agle registration required');
 const record=device[0],keyFile=path.join(os.homedir(),'Library/Application Support/Aglit AI/app-rsa-key.pem'),held=files.read(keyFile);
 if(!held)throw Error('Original installed private device identity unavailable');
 try{const key=crypto.createPrivateKey(held.bytes),actual=crypto.createPublicKey(key).export({type:'spki',format:'der'}),expected=crypto.createPublicKey(record.deviceIdentity.publicKey).export({type:'spki',format:'der'});
  if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength<4096||!actual.equals(expected)||record.deviceIdentity.publicKeyFingerprint!==originalPublicKeyFingerprint||crypto.createHash('sha256').update(actual).digest('hex')!==originalPublicKeyFingerprint)throw Error('Original installed device key differs from code-owned registration');
  files.unchanged(keyFile,held);return {deviceId:record.deviceId,publicKeyFingerprint:record.deviceIdentity.publicKeyFingerprint};
 }finally{held.bytes.fill(0);}
}
module.exports={assertOriginalAglePipelineIdentity};
