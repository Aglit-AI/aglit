'use strict';
// Runner-local explicit release mode. Sealed flavor preserves customer-full or enrolled-VM-only scope.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const schema=require('./pipeline-host-controller-update.schema.json');
const {parseWindowsPublisher,parseWindowsInstallerManifest,admitWindowsSignature}=require('./customer-windows-signature.cjs');
const {validate}=require('./package-customer-mac.cjs');
const macSchema=require('./customer-installer-manifest.schema.json');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const closed=(value,keys)=>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...keys].sort().join(','))throw Error('Unknown or missing host-controller update fields');};
const absolute=file=>{if(typeof file!=='string'||file.length>4096||!path.isAbsolute(file)||path.resolve(file)!==file||/[\r\n]/.test(file))throw Error('Canonical absolute host installer input required');return file;};
const producerPath=(file,platform)=>platform==='win'&&typeof file==='string'&&/^[A-Za-z]:\\/.test(file)?require('./pipeline-host-artifact-import.cjs').windowsPath(file):absolute(file);
const stamp=st=>[st.dev,st.ino,st.nlink,st.size,st.mode,st.mtimeMs,st.ctimeMs].join(':');
function privateBytes(file,maximum){absolute(file);const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>maximum||fs.realpathSync(file)!==file)throw Error('Canonical bounded installer metadata required');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const bytes=fs.readFileSync(fd);if(stamp(fs.fstatSync(fd))!==stamp(st)||stamp(fs.lstatSync(file))!==stamp(st))throw Error('Installer metadata changed');return bytes;}finally{fs.closeSync(fd);}}
function parseHostControllerUpdate(value){
 closed(value,[...schema.required,...(Object.hasOwn(value,'buildFlavor')?['buildFlavor']:[]),...(Object.hasOwn(value,'hostProducerAdmission')?['hostProducerAdmission']:[])]);if(Object.hasOwn(value,'buildFlavor')&&value.buildFlavor!=='managed-existing-vm')throw Error('Unknown managed host release flavor');if(value.kind!==schema.properties.kind.const||!new RegExp(schema.properties.releaseId.pattern).test(value.releaseId)||!new RegExp(schema.properties.sourceCommit.pattern).test(value.sourceCommit)||!Array.isArray(value.deviceIds)||value.deviceIds.length<1||value.deviceIds.length>32||new Set(value.deviceIds).size!==value.deviceIds.length||value.deviceIds.some(id=>typeof id!=='string'||!/^[a-f0-9]{16}$/.test(id)))throw Error('Invalid explicit host installer release identity');
 if(!value.installers||typeof value.installers!=='object'||Array.isArray(value.installers)||Object.keys(value.installers).length<1||Object.keys(value.installers).some(platform=>!['mac','win'].includes(platform)))throw Error('Explicit host installer platforms required');
 for(const [platform,installer] of Object.entries(value.installers)){closed(installer,[...schema.$defs.installer.required,...(Object.hasOwn(installer,'windowsPublisher')?['windowsPublisher']:[]),...(Object.hasOwn(installer,'artifactSourceCommit')?['artifactSourceCommit','hostInputSha256']:[])]);if(Object.hasOwn(installer,'windowsPublisher')){if(platform!=='win')throw Error('Windows publisher is restricted to Windows installers');parseWindowsPublisher(installer.windowsPublisher);}if(Object.hasOwn(installer,'artifactSourceCommit')&&(!/^[a-f0-9]{40}$/.test(installer.artifactSourceCommit)||!/^[a-f0-9]{64}$/.test(installer.hostInputSha256)))throw Error('Exact cached artifact provenance required');producerPath(installer.manifestPath,platform);producerPath(installer.installerPath,platform);if(typeof installer.manifestSha256!=='string'||!/^[a-f0-9]{64}$/.test(installer.manifestSha256))throw Error('Pinned shared installer manifest required');}
 if(Object.hasOwn(value,'hostProducerAdmission')){const ref=require('./pipeline-host-producer-admission.cjs').parseReference(value.hostProducerAdmission);if(ref.sourceCommit!==value.sourceCommit||ref.buildFlavor!==(value.buildFlavor??'customer-full')||JSON.stringify(ref.deviceIds)!==JSON.stringify(value.deviceIds)||Object.keys(value.installers).length!==1||!value.installers[ref.platform])throw Error('Sealed host admission differs from release binding');}
 return value;
}
function assertSealedHostControllerBinding(config,job,registered,binding){
 if(binding.releaseId!==job.releaseId||binding.sourceCommit!==job.sha||!Array.isArray(job.deviceIds)||!job.deviceIds.length||job.deviceIds.some(id=>!binding.deviceIds.includes(id)||!registered[id]?.connection||!binding.installers[registered[id].platform]))throw Error('Sealed shared host release differs from queued target/source');
 if(Boolean(binding.hostProducerAdmission)!==Boolean(job.hostProducerAdmission)||binding.hostProducerAdmission&&binding.hostProducerAdmission.admissionSha256!==require('./pipeline-host-producer-admission.cjs').parseReference(job.hostProducerAdmission).admissionSha256)throw Error('Original sealed host recipe admission required');
 if(binding.hostProducerAdmission)require('./pipeline-host-producer-admission.cjs').assertRecipePolicy(config,binding.hostProducerAdmission);
 if(job.resetPermissions===true)throw Error('Host updates cannot reset guest permissions');
 return binding;
}
function selectHostControllerUpdate(config,job,registered,stateDirectory){
 if(job.deploymentTarget!=='host-controller')return null;
 if(!['build','canary','promote'].includes(job.action))throw Error('Host-controller target is unavailable for this Pipeline action');
 if(job.action!=='build'){
  const file=path.join(stateDirectory,'host-controller-releases',job.releaseId+'.json');
  const bytes=privateBytes(file,65536);if(typeof job.receiptDigest!=='string'||sha(bytes)!==job.receiptDigest)throw Error('Host release differs from authenticated sealed build receipt');
  const binding=parseHostControllerUpdate(JSON.parse(bytes));
  assertSealedHostControllerBinding(config,job,registered,binding);
  return require('./pipeline-host-artifact-import.cjs').localizeImportedHostBinding({config,job,registered,binding,receiptDigest:sha(bytes)});
 }
 if(config.hostControllerUpdates===undefined)throw Error('Shared host installer producer inputs are not configured');
 if(!Array.isArray(config.hostControllerUpdates)||config.hostControllerUpdates.length>100)throw Error('Invalid host-controller release bindings');
 const bindings=config.hostControllerUpdates.map(parseHostControllerUpdate),ids=bindings.map(binding=>binding.releaseId);if(new Set(ids).size!==ids.length)throw Error('Duplicate host-controller release binding');
 const matches=bindings.filter(value=>value.sourceCommit===job.sha&&job.deviceIds.every(id=>value.deviceIds.includes(id)&&value.installers[registered[id]?.platform]));
 if(matches.length!==1)throw Error('One exact shared host installer producer binding required');const binding=matches[0];
 if(Object.values(binding.installers).some(installer=>installer.artifactSourceCommit&&installer.artifactSourceCommit!==binding.sourceCommit))throw Error('Cross-source host reuse requires the verified producer cache and sealed receipt');
 if(job.sha!==binding.sourceCommit||!Array.isArray(job.deviceIds)||!job.deviceIds.length||job.deviceIds.some(id=>!binding.deviceIds.includes(id)||!registered[id]?.connection||!binding.installers[registered[id].platform]))throw Error('Host update differs from explicitly bound Pipeline source/targets');
 if(job.resetPermissions===true)throw Error('Host installer updates cannot reset guest permissions');
 return binding;
}
function selectHostControllerAcceptance(config,check,registered,stateDirectory){
 const bytes=privateBytes(path.join(stateDirectory,'host-controller-releases',check.releaseId+'.json'),65536);if(sha(bytes)!==check.releaseReceiptDigest)throw Error('Host acceptance sealed receipt differs');
 const value=parseHostControllerUpdate(JSON.parse(bytes)),platform=registered[check.deviceId]?.platform;
 if((value.installers[platform]?.artifactSourceCommit??value.sourceCommit)!==check.hostSource)throw Error('Host acceptance actual artifact source differs');
 return selectHostControllerUpdate(config,{deploymentTarget:'host-controller',action:'canary',releaseId:check.releaseId,receiptDigest:check.releaseReceiptDigest,sha:value.sourceCommit,deviceIds:[check.deviceId],...(value.hostProducerAdmission?{hostProducerAdmission:value.hostProducerAdmission}:{})},registered,stateDirectory);
}
function unsignedHostControllerAcceptance(config,check,registered,binding,stateDirectory){
 const device=registered[check.deviceId],selected=binding.installers[device?.platform];
 if(device?.platform!=='win'||selected?.windowsPublisher)return null;
 const ref=require('./pipeline-host-producer-admission.cjs').assertRecipePolicy(config,binding.hostProducerAdmission);
 if(config.allowUnsignedWindows!==true||binding.buildFlavor!=='managed-existing-vm'||binding.releaseId!==check.releaseId||!binding.deviceIds.includes(check.deviceId)||ref.platform!=='win'||ref.buildFlavor!=='managed-existing-vm'||ref.recipeId!=='managed-windows-host'||ref.policyRevision!==1||ref.sourceCommit!==binding.sourceCommit||(selected.artifactSourceCommit??binding.sourceCommit)!==check.hostSource||!ref.deviceIds.includes(check.deviceId))throw Error('Original admitted internal Windows host policy required');
 if(binding.sourceCommit!==check.hostSource&&(typeof selected.hostInputSha256!=='string'||!/^[a-f0-9]{64}$/.test(selected.hostInputSha256)))throw Error('Exact cached Windows host input binding required');
 const manifestBytes=privateBytes(selected.manifestPath,16384),manifest=parseWindowsInstallerManifest(JSON.parse(manifestBytes),true);
 if(sha(manifestBytes)!==selected.manifestSha256||manifest.signed!==false||manifest.sourceCommit!==check.hostSource||manifest.sha256!==check.installerSha256)throw Error('Exact admitted unsigned Windows artifact required');
 if(!Number.isSafeInteger(check.createdAt)||check.createdAt<1||typeof check.deploymentId!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(check.deploymentId))throw Error('Original host installation required');
 const file=path.join(stateDirectory,'host-controller-updates',check.deploymentId+'-'+check.deviceId+'.json');
 const bytes=process.platform==='win32'?require('./customer-controller-windows-custody.cjs').heldPrivateWindowsBytes(file,8192):privateBytes(file,8192);
 if(process.platform!=='win32'){const st=fs.lstatSync(file);if(!process.getuid||st.uid!==process.getuid()||(st.mode&0o077)!==0)throw Error('Original private host install receipt required');}
 const receipt=JSON.parse(bytes);
 closed(receipt,['kind','jobId','deviceId','physicalHost','sourceCommit','installerSha256','installedVersion','nativeSignatureAdmitted','hostEntryAdmitted','enrollmentPreserved','vmPreserved','guestRuntimeModified','desktopVerified','modelAccountsVerified','checkedAt','platform']);
 if(receipt.kind!=='aglit-host-controller-install-receipt-v1'||receipt.platform!=='win'||receipt.jobId!==check.deploymentId||receipt.deviceId!==check.deviceId||receipt.physicalHost!==check.physicalHost||receipt.physicalHost!==(device.rolloutHostDns||device.dns)||receipt.sourceCommit!==check.hostSource||receipt.installerSha256!==manifest.sha256||receipt.installedVersion!==manifest.version||receipt.nativeSignatureAdmitted!=='explicit-unsigned-windows'||receipt.hostEntryAdmitted!==true||receipt.enrollmentPreserved!==true||receipt.vmPreserved!==true||receipt.guestRuntimeModified!==false||receipt.desktopVerified!==false||receipt.modelAccountsVerified!==false||!Number.isSafeInteger(receipt.checkedAt)||receipt.checkedAt<1||receipt.checkedAt>Date.now()||receipt.checkedAt>check.createdAt+120000)throw Error('Original admitted unsigned Windows installation receipt required');
 return {kind:'aglit-internal-windows-host-acceptance-v1',deploymentId:check.deploymentId,releaseId:check.releaseId,releaseReceiptDigest:check.releaseReceiptDigest,releaseSourceCommit:binding.sourceCommit,artifactSourceCommit:selected.artifactSourceCommit??binding.sourceCommit,hostInputSha256:selected.hostInputSha256??null,admission:ref,installationReceiptJson:bytes.toString('utf8'),installationReceiptSha256:sha(bytes)};
}
async function admitHostControllerInstaller(binding,platform,allowUnsignedWindows){
 const selected=binding.installers[platform];if(!selected)throw Error('Shared host installer is missing for target platform');
 const manifestBytes=privateBytes(selected.manifestPath,16384);if(sha(manifestBytes)!==selected.manifestSha256)throw Error('Shared host installer manifest changed');
 const managed=binding.buildFlavor==='managed-existing-vm';
 const manifest=platform==='mac'?validate(managed?require('./managed-host-installer-manifest.schema.json'):macSchema,JSON.parse(manifestBytes)):parseWindowsInstallerManifest(JSON.parse(manifestBytes),managed);
 if(managed&&manifest.signed!==true&&(platform!=='win'||allowUnsignedWindows!==true))throw Error('Signed existing-VM host artifact or explicit internal Windows policy required');
 if(platform==='win'){if(manifest.signed){if(!selected.windowsPublisher||manifest.publisher.subject!==selected.windowsPublisher.subject||manifest.publisher.certificateThumbprint!==selected.windowsPublisher.certificateThumbprint)throw Error('Windows artifact publisher differs from protected release binding');}else if(selected.windowsPublisher||allowUnsignedWindows!==true)throw Error('Signed Windows release cannot downgrade to unsigned');}
 if(manifest.sourceCommit!==(selected.artifactSourceCommit??binding.sourceCommit)||manifest.fileName!==path.basename(selected.installerPath))throw Error('Shared host installer source or unsigned policy mismatch');
 const file=selected.installerPath,st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size!==manifest.size||st.size>(platform==='mac'?32:8)*1024**3||fs.realpathSync(file)!==file)throw Error('Exact shared customer installer required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{if(platform==='win'){const magic=Buffer.alloc(2);if(fs.readSync(fd,magic,0,2,0)!==2||magic.toString()!=='MZ')throw Error('Actual customer Windows executable required');}
 const hash=crypto.createHash('sha256');for await(const bytes of fs.createReadStream(file,{fd,autoClose:false}))hash.update(bytes);if(hash.digest('hex')!==manifest.sha256||stamp(fs.fstatSync(fd))!==stamp(st)||stamp(fs.lstatSync(file))!==stamp(st))throw Error('Shared customer installer changed');}finally{fs.closeSync(fd);}
 // Native builders and the original native target verify Authenticode. Other OSes retain exact bytes, never infer native signature validity.
 if(platform==='win'&&process.platform==='win32')admitWindowsSignature(file,selected.windowsPublisher,allowUnsignedWindows===true);
 return Object.freeze({manifest,manifestBytes,manifestPath:selected.manifestPath,installer:file,...(selected.windowsPublisher?{windowsPublisher:selected.windowsPublisher}:{}),assertUnchanged(){if(!privateBytes(selected.manifestPath,16384).equals(manifestBytes)||stamp(fs.lstatSync(file))!==stamp(st))throw Error('Shared installer inputs changed');}});
}
function assertHostControllerReceipt(receipt,job,id,device,artifact){
 const keys=['kind','jobId','deviceId','physicalHost','sourceCommit','installerSha256','installedVersion','nativeSignatureAdmitted','hostEntryAdmitted','enrollmentPreserved','vmPreserved','guestRuntimeModified','desktopVerified','modelAccountsVerified','checkedAt','platform'];closed(receipt,keys);
 if(receipt.kind!=='aglit-host-controller-install-receipt-v1'||receipt.platform!==device.platform||!Number.isSafeInteger(receipt.checkedAt)||Math.abs(Date.now()-receipt.checkedAt)>120000||receipt.checkedAt<job.createdAt-120000||receipt.jobId!==job.id||receipt.deviceId!==id||receipt.physicalHost!==(device.rolloutHostDns||device.dns)||receipt.sourceCommit!==artifact.manifest.sourceCommit||receipt.installerSha256!==artifact.manifest.sha256||receipt.installedVersion!==artifact.manifest.version||receipt.nativeSignatureAdmitted!==(device.platform==='mac'?'notarized-developer-id':artifact.manifest.signed?'authenticode-windows':'explicit-unsigned-windows')||receipt.hostEntryAdmitted!==true||receipt.enrollmentPreserved!==true||receipt.vmPreserved!==true||receipt.guestRuntimeModified!==false||receipt.desktopVerified!==false||receipt.modelAccountsVerified!==false)throw Error('Unverified host installer outcome; guest readiness is not host evidence');return receipt;
}
async function sealHostControllerRelease(config,job,binding,admitted,registered,allowUnsignedWindows){
 const stateDirectory=config.stateDirectory;
 const directory=path.join(stateDirectory,'host-controller-releases');if(!fs.existsSync(directory))fs.mkdirSync(directory,{mode:0o700});
 const st=fs.lstatSync(directory);if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(directory)!==directory)throw Error('Private host release state required');
 const size=Object.values(admitted).reduce((sum,value)=>sum+value.manifest.size,0);await require('./pipeline-host-retention.cjs').assertSealedCapacity(config,registered,size);
 const output=path.join(directory,job.id);fs.mkdirSync(output,{mode:0o700});
 const disk=fs.statfsSync(output);if(disk.bavail*disk.bsize<size+2*1024**3)throw Error('Free space required to retain immutable shared host installers');
 const installers={};
 for(const [platform,artifact]of Object.entries(admitted)){
  artifact.assertUnchanged();const target=path.join(output,platform);fs.mkdirSync(target,{mode:0o700});
  const installerPath=path.join(target,artifact.manifest.fileName),manifestPath=path.join(target,platform==='mac'?'customer-installer.json':'customer-installer-windows.json');
  await fs.promises.copyFile(artifact.installer,installerPath,fs.constants.COPYFILE_EXCL);fs.chmodSync(installerPath,0o600);artifact.assertUnchanged();
  fs.writeFileSync(manifestPath,artifact.manifestBytes,{flag:'wx',mode:0o600});installers[platform]={installerPath,manifestPath,manifestSha256:sha(artifact.manifestBytes),...(artifact.windowsPublisher?{windowsPublisher:artifact.windowsPublisher}:{}),...(binding.installers[platform].artifactSourceCommit?{artifactSourceCommit:binding.installers[platform].artifactSourceCommit,hostInputSha256:binding.installers[platform].hostInputSha256}:{})};
 }
 const sealed={...binding,releaseId:job.id,installers};for(const platform of Object.keys(installers))await admitHostControllerInstaller(sealed,platform,allowUnsignedWindows);
 const bytes=Buffer.from(JSON.stringify(sealed)),file=path.join(directory,job.id+'.json');fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});return{binding:sealed,receiptDigest:sha(bytes)};
}
module.exports={unsignedHostControllerAcceptance,selectHostControllerAcceptance,sealHostControllerRelease,parseHostControllerUpdate,assertSealedHostControllerBinding,selectHostControllerUpdate,admitHostControllerInstaller,assertHostControllerReceipt};
