'use strict';
// Original-host delivery of the ordinary customer installer and shared native adapter.
const fs=require('node:fs'),path=require('node:path');
const {assertHostControllerReceipt}=require('./pipeline-host-controller-update.cjs');
const quote=value=>"'"+value.replace(/'/g,"'\\''")+"'";
const psQuote=value=>"'"+value.replace(/'/g,"''")+"'";
// Permit the reviewed local adapter in this child only; managed Group Policy wins.
const encoded=source=>'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -EncodedCommand '+Buffer.from(source,'utf16le').toString('base64');
async function installPipelineHostController({job,id,device,artifact,run,authorize,stateDirectory,allowUnsignedWindows=false,reconciliationId}){
 // Artifact metadata alone cannot select the native unsigned installer switch.
 if(typeof allowUnsignedWindows!=='boolean'||device.platform==='win'&&(typeof artifact.manifest.signed!=='boolean'||!artifact.manifest.signed&&(allowUnsignedWindows!==true||artifact.windowsPublisher)))throw Error('Existing explicit unsigned Windows policy required');
 const connection=device.connection,host=device.rolloutHostDns||device.dns,user=hostSshUser(connection);
 if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(user||'')||!/^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$/.test(host||'')||connection.physicalHost!==host||connection.vmName!==device.vmName)throw Error('Original registered physical host transport required');
 const destination=user+'@'+host,ssh=['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10',destination];
 const directory=path.join(stateDirectory,'host-controller-updates');if(!fs.existsSync(directory))fs.mkdirSync(directory,{mode:0o700});const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(directory)!==directory)throw Error('Private host receipt directory required');
 const receiptFile=path.join(directory,job.id+'-'+id+'.json');
 if(reconciliationId!==undefined&&(device.platform!=='mac'||!/^[a-f0-9-]{36}$/.test(reconciliationId)||!fs.existsSync(receiptFile)))throw Error('Original Mac installation receipt required for read-only verification');
 if(reconciliationId===undefined&&fs.existsSync(receiptFile))throw Error('Host update receipt already exists; inspect original outcome before retry');
 await authorize();artifact.assertUnchanged();
 let remote;
 if(device.platform==='mac'){
  remote=(await run('ssh',[...ssh,'/usr/bin/mktemp -d /private/tmp/aglit-host-installer.XXXXXXXX'],{capture:true,timeout:30000})).trim();
  if(!/^\/private\/tmp\/aglit-host-installer\.[A-Za-z0-9]{8}$/.test(remote))throw Error('Private native Mac staging unavailable');
 }else{
  const prepare="$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('Aglit-Host-Installer-'+[guid]::NewGuid().ToString());New-Item -ItemType Directory -Path $root|Out-Null;$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))};Set-Acl -LiteralPath $root -AclObject $acl;[Console]::Write($root)";
  remote=(await run('ssh',[...ssh,encoded(prepare)],{capture:true,timeout:30000})).trim();
  if(!/^[A-Za-z]:\\Users\\[^\r\n\\]+\\AppData\\Local\\Aglit-Host-Installer-[a-f0-9-]{36}$/.test(remote))throw Error('Private native Windows staging unavailable');
 }
 const suffix=device.platform==='mac'?'sh':'ps1',adapter=path.join(__dirname,'install-shared-host-controller.'+suffix),manifestName='customer-installer.json';
 const remotePath=name=>device.platform==='mac'?remote+'/'+name:remote+'\\'+name;
 // No repository checkout, OAuth data, private key or reusable runner credential is sent.
 for(const [from,name]of [[artifact.installer,artifact.manifest.fileName],[artifact.manifestPath,manifestName],[adapter,'install-shared-host-controller.'+suffix]]){
  await authorize();artifact.assertUnchanged();
  const target=device.platform==='mac'?remotePath(name):remotePath(name).replace(/\\/g,'/');
  await run('scp',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no',from,destination+':'+target],{timeout:1200000});
 }
 await authorize();artifact.assertUnchanged();
 const windowsPolicy=device.platform==='win'?(artifact.manifest.signed?' -ExpectedPublisherSubject '+psQuote(artifact.windowsPublisher.subject)+' -ExpectedPublisherCertificateThumbprint '+psQuote(artifact.windowsPublisher.certificateThumbprint):' -AllowUnsignedWindows'):'';
 let command;
 if(device.platform==='mac')command=['/bin/sh',remotePath('install-shared-host-controller.sh'),'--installer',remotePath(artifact.manifest.fileName),'--manifest',remotePath(manifestName),'--source',artifact.manifest.sourceCommit,'--sha256',artifact.manifest.sha256,'--expected-device-id',id,'--expected-public-key',device.deviceIdentity.publicKeyFingerprint].map(quote).join(' ');
 else command=encoded("$ErrorActionPreference='Stop';& "+psQuote(remotePath('install-shared-host-controller.ps1'))+' -Installer '+psQuote(remotePath(artifact.manifest.fileName))+' -Manifest '+psQuote(remotePath(manifestName))+' -Source '+psQuote(artifact.manifest.sourceCommit)+' -Sha256 '+psQuote(artifact.manifest.sha256)+windowsPolicy+' -ExpectedDeviceId '+psQuote(id)+' -ExpectedPublicKeyFingerprint '+psQuote(device.deviceIdentity.publicKeyFingerprint)+';if(!$?){exit 1}');
 const readReceipt=async verification=>{
  const readCommand=verification?(device.platform==='mac'?command+' --verify-installed':encoded("$ErrorActionPreference='Stop';& "+psQuote(remotePath('install-shared-host-controller.ps1'))+' -Installer '+psQuote(remotePath(artifact.manifest.fileName))+' -Manifest '+psQuote(remotePath(manifestName))+' -Source '+psQuote(artifact.manifest.sourceCommit)+' -Sha256 '+psQuote(artifact.manifest.sha256)+windowsPolicy+' -ExpectedDeviceId '+psQuote(id)+' -ExpectedPublicKeyFingerprint '+psQuote(device.deviceIdentity.publicKeyFingerprint)+' -VerifyInstalled;if(!$?){exit 1}')):command;
  const raw=await run('ssh',[...ssh,readCommand],{capture:true,timeout:verification?120000:1500000});
  const native=JSON.parse(raw.trim());
  const nativeKeys=['kind','platform','checkedAt','sourceCommit','installerSha256','installedVersion','nativeSignatureAdmitted','hostEntryAdmitted','enrollmentPreserved','vmPreserved','guestRuntimeModified','desktopVerified','modelAccountsVerified','enrolledDeviceId','enrolledPublicKeyFingerprint'];
  if(!native||typeof native!=='object'||Array.isArray(native)||Object.keys(native).sort().join(',')!==nativeKeys.sort().join(',')||native.kind!=='aglit-shared-host-controller-install-v1'||native.enrolledDeviceId!==id||native.enrolledPublicKeyFingerprint!==device.deviceIdentity.publicKeyFingerprint)throw Error('Original managed enrollment not preserved by shared installer');
  const {enrolledDeviceId,enrolledPublicKeyFingerprint,...fields}=native;
  return assertHostControllerReceipt({...fields,kind:'aglit-host-controller-install-receipt-v1',jobId:job.id,deviceId:id,physicalHost:host},job,id,device,artifact);
 };
 const receipt=await readReceipt(reconciliationId!==undefined);fs.writeFileSync(reconciliationId?receiptFile+'.reconciliation-'+reconciliationId+'.json':receiptFile,JSON.stringify(receipt),{flag:'wx',mode:0o600});
 Object.defineProperty(receipt,'refresh',{enumerable:false,value:async()=>{await authorize();const current=await readReceipt(true);fs.writeFileSync(receiptFile+'.verified.json',JSON.stringify(current),{flag:'wx',mode:0o600});return current;}});
 return receipt;
}
function hostSshUser(connection){
 // A direct-guest transport may use a different OS account from its physical
 // host. Never reinterpret the guest account as physical-host credentials.
 const directGuest=connection?.transport==='ssh'&&connection.guestDns;
 const user=connection?.physicalHostSshUser||(directGuest?undefined:connection?.sshUser);
 if(typeof user!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(user))throw Error('Explicit original physical-host SSH account required for host migration');
 return user;
}
function privateReceipt(file){
 const before=fs.lstatSync(file),stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||(before.mode&0o077)!==0||before.size<1||before.size>65536||fs.realpathSync(file)!==file)throw Error('Original private native receipt required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=fs.readFileSync(fd);if(stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))throw Error('Original native receipt changed');return bytes;}finally{fs.closeSync(fd);}
}
async function reconcileHostControllerInstallation({job,originalJob,id,device,artifact,run,authorize,stateDirectory}){
 if(process.platform!=='darwin'||device.platform!=='mac'||!['canary','promote'].includes(originalJob.action)||originalJob.deploymentTarget!=='host-controller')throw Error('Original Mac host installation required');
 const crypto=require('node:crypto'),digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
 const directory=path.join(stateDirectory,'host-controller-updates'),file=path.join(directory,originalJob.id+'-'+id+'.json');
 const bytes=privateReceipt(file),verified=privateReceipt(file+'.verified.json'),preservationBytes=privateReceipt(path.join(directory,originalJob.id+'-guest-preservation.json'));
 const original=JSON.parse(bytes),priorVerification=JSON.parse(verified),preservation=JSON.parse(preservationBytes);
 // These immutable receipts prove the original install and its post-install
 // verification returned, before the completion acknowledgement was lost.
 for(const receipt of [original,priorVerification]){
  if(!Number.isSafeInteger(receipt.checkedAt)||receipt.checkedAt<originalJob.createdAt-120000||receipt.checkedAt>Date.now())throw Error('Original installation timestamp required');
  assertHostControllerReceipt({...receipt,checkedAt:Date.now()},originalJob,id,device,artifact);
 }
 if(priorVerification.checkedAt<original.checkedAt||JSON.stringify(Object.keys(preservation).sort())!==JSON.stringify(['jobId','sourceCommit','observedAt','devices'].sort())||preservation.jobId!==originalJob.id||preservation.sourceCommit!==originalJob.sha||!Number.isSafeInteger(preservation.observedAt)||preservation.observedAt<priorVerification.checkedAt||preservation.observedAt>Date.now()||!Array.isArray(preservation.devices)||preservation.devices.length!==originalJob.deviceIds.length)throw Error('Original post-install guest preservation required');
 const priorGuest=preservation.devices.filter(value=>value.deviceId===id);if(priorGuest.length!==1||Object.keys(priorGuest[0]).sort().join(',')!=='activeGenerationId,deviceId,supervisorPid'||!Number.isSafeInteger(priorGuest[0].supervisorPid)||priorGuest[0].supervisorPid<1||typeof priorGuest[0].activeGenerationId!=='string')throw Error('Original preserved guest binding required');
 await authorize();
 const destination=hostSshUser(device.connection)+'@'+(device.rolloutHostDns||device.dns);
 // Conservative native closure check, before staging any read-only verifier.
 // The process-list command contains none of the installer selectors.
 const processText=await run('ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10',destination,'/bin/ps -axo pid=,ppid=,args='],{capture:true,timeout:30000});
 if(processText.split('\n').some(line=>/install-shared-host-controller\.sh|\/usr\/sbin\/installer\s|hdiutil\s+(?:attach|detach).*aglit-host-installer/.test(line)))throw Error('Original native installer children remain active');
 const receipt=await installPipelineHostController({job:originalJob,id,device,artifact,run,authorize,stateDirectory,reconciliationId:job.id});
 if(!privateReceipt(file).equals(bytes)||!privateReceipt(file+'.verified.json').equals(verified)||!privateReceipt(path.join(directory,originalJob.id+'-guest-preservation.json')).equals(preservationBytes))throw Error('Original host receipts changed during reconciliation');
 return {receipt,preservedGuest:{...priorGuest[0],deviceFingerprint:device.deviceIdentity.publicKeyFingerprint,originalReceiptSha256:digest(bytes),preservationSha256:digest(preservationBytes)}};
}
module.exports={installPipelineHostController,hostSshUser,reconcileHostControllerInstallation};
