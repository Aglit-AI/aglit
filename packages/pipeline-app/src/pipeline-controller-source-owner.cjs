'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
// Public SPKI pin only. No registry, employee address or physical-host route is
// packaged here. The private source rechecks the complete original registration.
const fingerprint='f4dc9512bdf3073587e6a932e27072316910847aff34c672cd60f075add023e2';
function originalControllerSourceDirectory(){
 if(process.platform!=='darwin'||process.getuid?.()!==501)throw Error('Original controller source owner unavailable');
 const file=path.join(os.homedir(),'Library/Application Support/Aglit AI/app-rsa-key.pem');
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.uid!==process.getuid()||(stat.mode&0o077)||stat.size>65536)throw Error('Private installed controller identity required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let bytes;
 try{
  const held=fs.fstatSync(fd);if(held.dev!==stat.dev||held.ino!==stat.ino||held.size!==stat.size)throw Error('Installed identity changed');
  bytes=fs.readFileSync(fd);const key=crypto.createPrivateKey(bytes),spki=crypto.createPublicKey(key).export({type:'spki',format:'der'});
  if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength<4096||crypto.createHash('sha256').update(spki).digest('hex')!==fingerprint)throw Error('Original controller source identity differs');
  const after=fs.lstatSync(file);if(['dev','ino','size','mtimeMs','ctimeMs'].some(name=>stat[name]!==after[name]))throw Error('Installed identity changed');
 }finally{bytes?.fill(0);fs.closeSync(fd);}
 const root=path.join(os.homedir(),'Projects','aglit-ai'),statRoot=fs.lstatSync(root);
 if(!statRoot.isDirectory()||statRoot.isSymbolicLink()||statRoot.uid!==process.getuid()||(statRoot.mode&0o022)||fs.realpathSync(root)!==root)throw Error('Canonical original controller source required');
 return root;
}
module.exports={originalControllerSourceDirectory};
