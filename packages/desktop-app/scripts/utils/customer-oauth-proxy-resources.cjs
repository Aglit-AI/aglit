'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto'),{execFileSync}=require('node:child_process');
const {oauthProxyLibraryRelease,checkOAuthProxyExecutable}=require('../../../host-setup-shared/src/contracts/oauth-proxy-release.cjs');
// Desktop re-signs this pinned vendor payload with its own publisher. Host keeps
// the shared contract's separate publisher requirement.
const desktopMacPublisherRequirement='=anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[subject.CN] = "Developer ID Application: Allen Wang (JXF6MR68Q8)"';
const windows=process.platform==='win32';
const executableMaximum=windows?134217728:268435456;
const windowsCustody=windows?require('../../../../scripts/deploy/customer-controller-windows-custody.cjs'):null;
const platformArch=process.platform+'-'+process.arch,executableName=windows?'cli-proxy-api.exe':'cli-proxy-api';
const fail=()=>{throw Error('Pinned native OAuth resources required');};
const artifactSigned=()=>require('./windows-artifact-signing.cjs').settings()!==null&&!process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY;
const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
const directory=file=>{const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o022)||fs.realpathSync(file)!==file)fail();};
const directories=(...paths)=>{
 if(windows)windowsCustody.admitWindowsDirectoryBatch(paths,false);
 else paths.forEach(directory);
};
const held=(file,maximum)=>{
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const s=fs.fstatSync(fd);if(!s.isFile()||(!windows&&(s.uid!==process.getuid?.()||(s.mode&0o022)))||s.nlink!==1||s.size<1||s.size>maximum||fs.realpathSync(file)!==file)fail();
  const bytes=windows?windowsCustody.heldBytes(file,maximum):fs.readFileSync(fd),assertCurrent=()=>{if(windows&&!windowsCustody.heldBytes(file,maximum).equals(bytes))fail();if(stamp(fs.fstatSync(fd))!==stamp(s)||stamp(fs.lstatSync(file))!==stamp(s))fail();};
  assertCurrent();return{bytes,assertCurrent,close:()=>fs.closeSync(fd)};
 }catch(error){fs.closeSync(fd);throw error;}
};
/** Public software inputs only. Account material never enters packaging. */
function admitOAuthProxyResources(source){
 if(!oauthProxyLibraryRelease.executableSha256[platformArch]||typeof source!=='string'||!path.isAbsolute(source)||path.resolve(source)!==source)fail();
 directories(source);
 const executable=held(path.join(source,executableName),executableMaximum);let license;
 try{
  license=held(path.join(source,'LICENSE'),65536);
  if(checkOAuthProxyExecutable(executable.bytes,platformArch)!=='vendor'||createHash('sha256').update(license.bytes).digest('hex')!==(windows?oauthProxyLibraryRelease.windowsLicenseSha256:oauthProxyLibraryRelease.licenseSha256))fail();
 }catch(error){executable.close();license?.close();throw error;}
 const verifyDirectories=(...extra)=>{directories(source,...extra);executable.assertCurrent();license.assertCurrent();};
 const verifyInputs=()=>verifyDirectories();
 const verifyCopied=(resources,signed=false)=>{
  const root=path.join(resources,'cli-proxy-api');verifyDirectories(resources,root);
  const copied=held(path.join(root,executableName),executableMaximum);let copiedLicense;
  try{
   copiedLicense=held(path.join(root,'LICENSE'),65536);
   // A Windows Artifact Signing build signs this vendor exe; admit only an
   // Authenticode-only change to the pinned vendor bytes.
   const admission=windows&&artifactSigned()&&require('./pe-authenticode.cjs').isSignedCopyOf(copied.bytes,executable.bytes)?'vendor':checkOAuthProxyExecutable(copied.bytes,platformArch);
   if(!copiedLicense.bytes.equals(license.bytes))fail();
   if(!windows&&(signed||admission==='publisher-required'))execFileSync('/usr/bin/codesign',['--verify','--strict','--all-architectures','-R',desktopMacPublisherRequirement,path.join(root,executableName)],{timeout:15000,stdio:'pipe'});
   copied.assertCurrent();copiedLicense.assertCurrent();verifyInputs();
  }finally{copied.close();copiedLicense?.close();}
 };
 return{extraResources:[executableName,'LICENSE'].map(name=>({from:path.join(source,name),to:'cli-proxy-api/'+name})),verifyInputs,verifyCopied,close:()=>{executable.close();license.close();}};
}
module.exports={admitOAuthProxyResources};
