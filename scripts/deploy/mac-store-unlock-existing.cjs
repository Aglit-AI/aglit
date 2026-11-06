'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const team='JXF6MR68Q8',keychainPath=path.join(os.homedir(),'Library/Keychains/aglit-mac-store-'+team+'-native.keychain-db');
// Refresh the existing lock state at the signing boundary; never change ACLs,
// keychain settings, search lists or identities, and never retry authentication.
function unlockExisting(expectedKeychain){
 if(process.platform!=='darwin'||process.arch!=='arm64'||expectedKeychain!==keychainPath)throw Error('Original native Mac Store keychain required');
 const stat=fs.lstatSync(keychainPath);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077)||fs.realpathSync(keychainPath)!==keychainPath)throw Error('Private original Store keychain required');
 const value=require('../dev/deployer-secrets.cjs').readSecretJson('aglit-mac-store-installer-signing-'+team);
 const certificate=new crypto.X509Certificate(Buffer.from(value.certificateDerBase64,'base64'));
 if(value.teamId!==team||typeof value.pkcs12Password!=='string'||!value.pkcs12Password||certificate.fingerprint256.replaceAll(':','').toLowerCase()!==value.certificateSha256.replaceAll(':','').toLowerCase()||!certificate.subject.split('\n').includes('OU='+team))throw Error('Provisioned Store credential differs');
 const password=crypto.createHmac('sha256',value.pkcs12Password).update('aglit-mac-store-keychain-v1\0'+team).digest('base64url');
 const quote=value=>'"'+value.replaceAll('\\','\\\\').replaceAll('"','\\"')+'"';
 const result=spawnSync('/usr/bin/security',['-i'],{input:'unlock-keychain -p '+quote(password)+' '+quote(keychainPath)+'\n',encoding:'utf8',timeout:30000});
 // security's output may contain its input. Only report the outcome.
 if(result.status!==0||result.error||result.signal)throw Error('Original Mac Store keychain unlock failed; no authentication retry');
 return {keychainPath};
}
module.exports={unlockExisting};
