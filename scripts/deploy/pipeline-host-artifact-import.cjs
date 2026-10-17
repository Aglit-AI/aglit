'use strict';
// Automatic, authenticated-job handoff from an existing native Windows builder.
// Original receipt bytes remain authoritative; local paths are a separate projection.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const schema=require('./pipeline-host-artifact-source.schema.json');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const need=value=>{if(!value)throw Error('Exact original Windows host artifact import required');};
function closed(value,keys){need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.slice().sort().join(','));}
function windowsPath(file){
 need(typeof file==='string'&&file.length<=4096&&/^[A-Za-z]:\\/.test(file)&&path.win32.resolve(file)===file);
 need(file.slice(3).split('\\').every(part=>part&&/^[A-Za-z0-9 ._()-]+$/.test(part)&&!/[. ]$/.test(part)&&part!=='.'&&part!=='..'));
 return file;
}
function parseSource(value){
 closed(value,schema.required);need(value.kind===schema.properties.kind.const&&value.platform==='win');
 for(const key of ['sourceDeviceId','physicalHost','sshUser'])need(typeof value[key]==='string'&&new RegExp(schema.properties[key].pattern).test(value[key]));
 windowsPath(value.stateDirectory);need(Array.isArray(value.deviceIds)&&value.deviceIds.length>=1&&value.deviceIds.length<=3&&new Set(value.deviceIds).size===value.deviceIds.length&&value.deviceIds.every(id=>typeof id==='string'&&/^[a-f0-9]{16}$/.test(id))&&value.deviceIds.includes(value.sourceDeviceId));
 return value;
}
function sources(config){
 const values=config.hostArtifactSources??[];need(Array.isArray(values)&&values.length<=20);const parsed=values.map(parseSource);
 need(new Set(parsed.map(s=>s.sourceDeviceId)).size===parsed.length);return parsed;
}
function selectedSource(config,job,registered){
 need(process.platform==='darwin'&&job.deploymentTarget==='host-controller'&&['canary','promote'].includes(job.action)&&job.resetPermissions!==true);
 need(typeof job.releaseId==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(job.releaseId)&&typeof job.receiptDigest==='string'&&/^[a-f0-9]{64}$/.test(job.receiptDigest)&&typeof job.sha==='string'&&/^[a-f0-9]{40}$/.test(job.sha));
 need(Array.isArray(job.deviceIds)&&job.deviceIds.length>=1&&job.deviceIds.length<=3&&new Set(job.deviceIds).size===job.deviceIds.length&&job.deviceIds.every(id=>registered[id]?.platform==='win'));
 const matches=sources(config).filter(s=>job.deviceIds.every(id=>s.deviceIds.includes(id)));need(matches.length===1);const source=matches[0],original=registered[source.sourceDeviceId];
 need(original?.platform==='win'&&original.connection?.physicalHost===source.physicalHost&&(original.rolloutHostDns||original.dns)===source.physicalHost&&source.sshUser===require('./pipeline-host-controller-transport.cjs').hostSshUser(original.connection)&&original.connection.vmName===original.vmName&&typeof original.deviceIdentity?.publicKeyFingerprint==='string'&&/^[a-f0-9]{64}$/.test(original.deviceIdentity.publicKeyFingerprint));
 need(source.deviceIds.every(id=>registered[id]?.platform==='win'&&registered[id]?.connection));return{source,original};
}
function localDirectory(directory,create=false){
 need(typeof directory==='string'&&path.isAbsolute(directory)&&path.resolve(directory)===directory);
 if(create&&!fs.existsSync(directory))fs.mkdirSync(directory,{mode:0o700});
 const st=fs.lstatSync(directory);need(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync(directory)===directory&&!(st.mode&0o077)&&(!process.getuid||st.uid===process.getuid()));return directory;
}
function localBytes(file,maximum){
 const st=fs.lstatSync(file);need(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size>=1&&st.size<=maximum&&!(st.mode&0o077)&&(!process.getuid||st.uid===process.getuid())&&fs.realpathSync(file)===file);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
 try{need(stamp(fs.fstatSync(fd))===stamp(st));const bytes=fs.readFileSync(fd);need(bytes.length===st.size&&stamp(fs.fstatSync(fd))===stamp(st)&&stamp(fs.lstatSync(file))===stamp(st));return bytes;}finally{fs.closeSync(fd);}
}
function writeExclusive(file,bytes){const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function importPaths(stateDirectory,releaseId,receiptDigest){
 localDirectory(stateDirectory);const root=path.join(stateDirectory,'host-controller-imports'),directory=path.join(root,releaseId+'-'+receiptDigest);
 return{root,directory,platform:path.join(directory,'win'),original:path.join(directory,'source-receipt.json'),complete:path.join(directory,'complete.json')};
}
function nativePaths(source,binding){
 need(Object.keys(binding.installers).join(',')==='win'&&binding.deviceIds.length<=3&&binding.deviceIds.every(id=>source.deviceIds.includes(id)));
 const selected=binding.installers.win,directory=path.win32.join(source.stateDirectory,'host-controller-releases',binding.releaseId,'win');
 windowsPath(selected.manifestPath);windowsPath(selected.installerPath);const fileName=path.win32.basename(selected.installerPath);
 need(/^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,180}\.exe$/.test(fileName)&&selected.installerPath===path.win32.join(directory,fileName)&&selected.manifestPath===path.win32.join(directory,'customer-installer-windows.json'));
 return{directory,fileName,manifest:selected.manifestPath,installer:selected.installerPath};
}
const psQuote=value=>"'"+value.replace(/'/g,"''")+"'";
function sourceReadScript({source,original,job,files=[],transfer=null}){
 const fileRows=files.map(f=>`[pscustomobject]@{path=${psQuote(f.path)};name=${psQuote(f.name)};maximum=[long]${f.maximum}}`).join(',');
 const response=transfer?String.raw`$file=${psQuote(transfer.path)};Canonical $file;$stream=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);try{[AglitPipelineArtifactFile]::Assert($stream.SafeFileHandle,$file,$sid);if($stream.Length -ne [long]${transfer.size} -or $stream.Length -gt [long]${transfer.maximum}){throw 'Exact bounded artifact required'};$sha=[Security.Cryptography.SHA256]::Create();try{$hash=([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()};if($hash -cne ${psQuote(transfer.sha256)}){throw 'Original artifact hash differs'};$stream.Position=0;$output=[Console]::OpenStandardOutput();$buffer=New-Object byte[] 65536;while(($count=$stream.Read($buffer,0,$buffer.Length)) -gt 0){$output.Write($buffer,0,$count)};$output.Flush();[AglitPipelineArtifactFile]::Assert($stream.SafeFileHandle,$file,$sid)}finally{$stream.Dispose()}`:String.raw`$rows=@();foreach($file in @(${fileRows})){$proof=Held $file.path $file.maximum $false;$rows+=@([pscustomobject]@{name=$file.name;size=$proof.size;sha256=$proof.sha256})}
[pscustomobject]@{kind='aglit-original-windows-host-artifact-source-v1';sourceDeviceId=$owner.deviceId;physicalHost=$owner.originalHostDns;receiptSha256=$receipt.sha256;receiptBase64=$receipt.content;files=$rows}|ConvertTo-Json -Depth 4 -Compress`;
 const code=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
Add-Type -TypeDefinition @'
using System;using System.Text;using System.Runtime.InteropServices;using System.Security.AccessControl;using System.Security.Principal;using Microsoft.Win32.SafeHandles;
public static class AglitPipelineArtifactFile {
 [StructLayout(LayoutKind.Sequential)]struct Info{public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder p,uint n,uint flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityInfo(SafeFileHandle h,uint type,uint flags,out IntPtr o,out IntPtr g,out IntPtr d,out IntPtr s,out IntPtr desc);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityDescriptorLength(IntPtr d);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr p);
 public static void Assert(SafeFileHandle handle,string expected,string sid){Info i;if(!GetFileInformationByHandle(handle,out i)||i.Links!=1||(i.Attributes&0x410)!=0)throw new Exception();var p=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(handle,p,32768,0);if(n==0||n>=32768||p.ToString()!=@"\\?\"+expected)throw new Exception();IntPtr o,g,d,s,desc;if(GetSecurityInfo(handle,1,5,out o,out g,out d,out s,out desc)!=0||desc==IntPtr.Zero)throw new Exception();try{uint length=GetSecurityDescriptorLength(desc);if(length<20||length>65536)throw new Exception();var bytes=new byte[length];Marshal.Copy(desc,bytes,0,(int)length);var acl=new RawSecurityDescriptor(bytes,0);if(acl.Owner==null||acl.Owner.Value!=sid||acl.DiscretionaryAcl==null)throw new Exception();uint writes=(uint)(FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership)|0x50000000;foreach(GenericAce raw in acl.DiscretionaryAcl){var a=raw as CommonAce;if(a==null||a.AceQualifier!=AceQualifier.AccessAllowed)throw new Exception();string who=a.SecurityIdentifier.Value;if(((uint)a.AccessMask&writes)!=0&&who!=sid&&who!="S-1-5-18"&&who!="S-1-5-32-544")throw new Exception();}}finally{LocalFree(desc);}}
}
'@
function Canonical([string]$file){if([IO.Path]::GetFullPath($file) -cne $file){throw 'Canonical source required'};for($at=$file;$at;$at=Split-Path -Parent $at){$item=Get-Item -LiteralPath $at -Force;if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Original source path required'}}}
function Held([string]$file,[long]$maximum,[bool]$content){Canonical $file;$stream=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);try{[AglitPipelineArtifactFile]::Assert($stream.SafeFileHandle,$file,$sid);if($stream.Length -lt 1 -or $stream.Length -gt $maximum){throw 'Bounded original source required'};$sha=[Security.Cryptography.SHA256]::Create();try{$hash=([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()};$bytes=$null;if($content){$stream.Position=0;$bytes=New-Object byte[] ([int]$stream.Length);$offset=0;while($offset -lt $bytes.Length){$count=$stream.Read($bytes,$offset,$bytes.Length-$offset);if($count -lt 1){throw 'Complete source required'};$offset+=$count}};[AglitPipelineArtifactFile]::Assert($stream.SafeFileHandle,$file,$sid);return [pscustomobject]@{size=$stream.Length;sha256=$hash;content=$(if($content){[Convert]::ToBase64String($bytes)}else{$null})}}finally{$stream.Dispose()}}
$root=${psQuote(source.stateDirectory)};if($root -cne (Join-Path $env:USERPROFILE '.aglit-ai\pipeline')){throw 'Original builder profile required'};Canonical $root
$enrollment='C:\ProgramData\Aglit AI Host Controller\managed\host-vm-enrollment.json';Canonical $enrollment;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
foreach($file in @((Split-Path -Parent (Split-Path -Parent $enrollment)),(Split-Path -Parent $enrollment),$enrollment)){$acl=Get-Acl -LiteralPath $file;if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){throw 'Original administrator enrollment required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18',$sid) -or ($rule.IdentityReference.Value -eq $sid -and ([int]$rule.FileSystemRights -band 0xD0116))){throw 'Protected original enrollment required'}}}
$item=Get-Item -LiteralPath $enrollment;if($item.PSIsContainer -or $item.Length -lt 1 -or $item.Length -gt 32768){throw 'Bounded original enrollment required'};$owner=[IO.File]::ReadAllText($enrollment)|ConvertFrom-Json
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant();$sha=[Security.Cryptography.SHA256]::Create();try{$binding='customer-windows:'+([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($hardware)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
if($owner.kind -cne 'aglit-managed-windows-hyperv-enrollment-v1' -or $owner.deviceId -cne ${psQuote(source.sourceDeviceId)} -or $owner.originalHostDns -cne ${psQuote(source.physicalHost)} -or $owner.runtimeSid -cne $sid -or $owner.hostBinding -cne $binding -or $owner.publicKeyFingerprint -cne ${psQuote(original.deviceIdentity.publicKeyFingerprint)} -or $owner.vmName -cne ${psQuote(original.vmName)} -or (Get-VM -Id $owner.vmId).Name -cne ${psQuote(original.vmName)}){throw 'Original enrolled build host required'}
$receipt=Held (Join-Path $root ${psQuote(path.win32.join('host-controller-releases',job.releaseId+'.json'))}) 65536 $true;if($receipt.sha256 -cne ${psQuote(job.receiptDigest)}){throw 'Canonical sealed receipt differs'}
${response}`;
 return code;
}
// Public bounded helper source travels over stdin, below Windows command-line limits.
const sourceReadCommand='powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from("$ErrorActionPreference='Stop';$source=[Console]::In.ReadToEnd();if($source.Length -gt 32768){throw 'Bounded source helper required'};&([ScriptBlock]::Create($source))",'utf16le').toString('base64');
function parseProof(raw,source,job){
 need(typeof raw==='string'&&Buffer.byteLength(raw)<=131072);const proof=JSON.parse(raw.trim());closed(proof,['kind','sourceDeviceId','physicalHost','receiptSha256','receiptBase64','files']);
 need(proof.kind==='aglit-original-windows-host-artifact-source-v1'&&proof.sourceDeviceId===source.sourceDeviceId&&proof.physicalHost===source.physicalHost&&proof.receiptSha256===job.receiptDigest&&typeof proof.receiptBase64==='string'&&/^[A-Za-z0-9+/]+={0,2}$/.test(proof.receiptBase64)&&Array.isArray(proof.files)&&proof.files.length<=2);
 const bytes=Buffer.from(proof.receiptBase64,'base64');need(bytes.length>=1&&bytes.length<=65536&&bytes.toString('base64')===proof.receiptBase64&&digest(bytes)===job.receiptDigest);return{proof,bytes};
}
function localBinding(binding,paths,fileName){return{...binding,installers:{win:{...binding.installers.win,manifestPath:path.join(paths.platform,'customer-installer-windows.json'),installerPath:path.join(paths.platform,fileName)}}};}
function localizeImportedHostBinding({config,job,registered,binding,receiptDigest}){
 if(!binding.installers.win||path.isAbsolute(binding.installers.win.installerPath))return binding;
 const{source}=selectedSource(config,job,registered),native=nativePaths(source,binding),paths=importPaths(config.stateDirectory,binding.releaseId,receiptDigest);
 localDirectory(paths.root);localDirectory(paths.directory);localDirectory(paths.platform);
 const complete=JSON.parse(localBytes(paths.complete,16384));closed(complete,schema.$defs.completion.required);
 need(complete.kind===schema.$defs.completion.properties.kind.const&&complete.releaseId===binding.releaseId&&complete.receiptDigest===receiptDigest&&complete.sourceCommit===binding.sourceCommit&&complete.sourceDeviceId===source.sourceDeviceId&&complete.physicalHost===source.physicalHost&&complete.sourceStateDirectory===source.stateDirectory&&JSON.stringify(complete.deviceIds)===JSON.stringify(binding.deviceIds)&&complete.manifestSha256===binding.installers.win.manifestSha256&&typeof complete.installerSha256==='string'&&/^[a-f0-9]{64}$/.test(complete.installerSha256)&&Number.isSafeInteger(complete.installerSize)&&complete.installerSize>=1&&complete.installerSize<=8*1024**3&&digest(localBytes(paths.original,65536))===receiptDigest);
 const manifestBytes=localBytes(path.join(paths.platform,'customer-installer-windows.json'),16384);need(digest(manifestBytes)===binding.installers.win.manifestSha256);const manifest=JSON.parse(manifestBytes);need(manifest.sha256===complete.installerSha256&&manifest.size===complete.installerSize);
 return localBinding(binding,paths,native.fileName);
}
async function importHostControllerRelease({config,job,registered,run,authorize}){
 if(process.platform!=='darwin'||job.deploymentTarget!=='host-controller'||!['canary','promote'].includes(job.action)||!Array.isArray(job.deviceIds)||!job.deviceIds.every(id=>registered[id]?.platform==='win'))return false;
 // Validate closed source configuration before any external operation, even on a hit.
 sources(config);need(typeof job.releaseId==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(job.releaseId)&&typeof job.receiptDigest==='string'&&/^[a-f0-9]{64}$/.test(job.receiptDigest));
 const paths=importPaths(config.stateDirectory,job.releaseId,job.receiptDigest),releases=path.join(config.stateDirectory,'host-controller-releases'),receiptFile=path.join(releases,job.releaseId+'.json');
 if(fs.existsSync(receiptFile))return false;
 const{source,original}=selectedSource(config,job,registered);
 await authorize();
 localDirectory(paths.root,true);need(!fs.existsSync(paths.directory));fs.mkdirSync(paths.directory,{mode:0o700});fs.mkdirSync(paths.platform,{mode:0o700});
 const destination=source.sshUser+'@'+source.physicalHost,ssh=['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10',destination];
 await authorize();const first=parseProof(await run('ssh',[...ssh,sourceReadCommand],{input:sourceReadScript({source,original,job}),capture:true,timeout:120000}),source,job);need(first.proof.files.length===0);
 const host=require('./pipeline-host-controller-update.cjs'),binding=host.parseHostControllerUpdate(JSON.parse(first.bytes));host.assertSealedHostControllerBinding(config,job,registered,binding);const native=nativePaths(source,binding);
 const files=[{path:native.manifest,name:'customer-installer-windows.json',maximum:16384},{path:native.installer,name:native.fileName,maximum:8*1024**3}];
 await authorize();const inspected=parseProof(await run('ssh',[...ssh,sourceReadCommand],{input:sourceReadScript({source,original,job,files}),capture:true,timeout:300000}),source,job);need(inspected.bytes.equals(first.bytes)&&inspected.proof.files.length===2);
 for(let i=0;i<files.length;i++){const proof=inspected.proof.files[i];closed(proof,['name','size','sha256']);need(proof.name===files[i].name&&Number.isSafeInteger(proof.size)&&proof.size>=1&&proof.size<=files[i].maximum&&typeof proof.sha256==='string'&&/^[a-f0-9]{64}$/.test(proof.sha256));}
 need(inspected.proof.files[0].sha256===binding.installers.win.manifestSha256);
 const diskBudget=require('./pipeline-disk-budget.cjs'),configuredFloor=config.minimumBuildFreeBytes??0;need(Number.isSafeInteger(configuredFloor)&&configuredFloor>=0);const minimumFreeBytes=Math.max(configuredFloor,diskBudget.RUNNING_RESERVE_BYTES),payloadBytes=inspected.proof.files.reduce((sum,file)=>sum+file.size,131072);
 need(Number.isSafeInteger(minimumFreeBytes+payloadBytes));
 diskBudget.assertBuildCapacity({stateDirectory:paths.directory,artifactDirectory:paths.directory,releasePipelineDirectory:paths.directory,minimumBuildFreeBytes:minimumFreeBytes},{minimum:minimumFreeBytes+payloadBytes});
 for(let i=0;i<files.length;i++){await authorize();const file=files[i],proof=inspected.proof.files[i],local=path.join(paths.platform,file.name);need(!fs.existsSync(local));await run('ssh',[...ssh,sourceReadCommand],{input:sourceReadScript({source,original,job,transfer:{...file,size:proof.size,sha256:proof.sha256}}),capture:true,outputArtifact:{path:local,size:proof.size,sha256:proof.sha256,maximum:file.maximum,minimumFreeBytes},timeout:1200000});}
 const artifact=await host.admitHostControllerInstaller(localBinding(binding,paths,native.fileName),'win',config.allowUnsignedWindows===true),proof=inspected.proof.files[1];need(artifact.manifest.sha256===proof.sha256&&artifact.manifest.size===proof.size);
 await authorize();artifact.assertUnchanged();diskBudget.assertBuildCapacity({stateDirectory:paths.directory,artifactDirectory:paths.directory,releasePipelineDirectory:paths.directory,minimumBuildFreeBytes:minimumFreeBytes},{minimum:minimumFreeBytes+131072});writeExclusive(paths.original,first.bytes);
 writeExclusive(paths.complete,Buffer.from(JSON.stringify({kind:schema.$defs.completion.properties.kind.const,releaseId:job.releaseId,receiptDigest:job.receiptDigest,sourceCommit:job.sha,sourceDeviceId:source.sourceDeviceId,physicalHost:source.physicalHost,sourceStateDirectory:source.stateDirectory,deviceIds:binding.deviceIds,manifestSha256:binding.installers.win.manifestSha256,installerSha256:proof.sha256,installerSize:proof.size})+'\n'));
 localDirectory(releases,true);const temporary=path.join(releases,'.'+job.releaseId+'-'+job.receiptDigest+'.tmp');writeExclusive(temporary,first.bytes);fs.linkSync(temporary,receiptFile);fs.unlinkSync(temporary);
 need(digest(localBytes(receiptFile,65536))===job.receiptDigest);return true;
}
module.exports={parseSource,windowsPath,localizeImportedHostBinding,importHostControllerRelease};
