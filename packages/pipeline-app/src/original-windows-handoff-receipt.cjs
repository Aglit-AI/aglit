'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const nativeFiles=require('../../../scripts/deploy/pipeline-windows-private.cjs');
// Frozen original enrolled public SPKI digest; no unrelated device roster is shipped.
const ORIGINAL_PUBLIC_KEY_SHA256='d8fe6a00faa2d4b6716a8f3c7d39d30deccec9d8e48d6406f13e774a57521339';
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const same=(a,b)=>['deviceId','hostBinding','vmId','runtimeSid','publicKeyFingerprint','enrollmentSha256'].every(key=>a?.[key]===b?.[key]);
const root=()=>path.join(os.homedir(),'.aglit-ai/pipelines/physical-host-handoff');
const installedFile=()=>path.join(root(),'original-eglit.json');
function assertOriginalGuest(binding){
 if(!binding||Object.keys(binding).sort().join(',')!=='deviceId,guestHardwareId,guestPublicKeyFingerprint,guestSid,physicalHostDns,vmName'||binding.vmName!=='Aglit-Windows-VM'||/[\0\r\n]/.test(binding.vmName)||!/^[a-f0-9]{64}$/.test(binding.guestPublicKeyFingerprint||'')||!/^S-1-5-21-(?:[0-9]+-){3}[0-9]+$/.test(binding.guestSid||'')||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(binding.guestHardwareId||''))throw Error('Closed original guest profile required');
 if(process.platform!=='win32'||process.arch!=='x64'||binding?.deviceId!=='ecc0ab8810cb1ebf'||binding.physicalHostDns!=='allens-windows.tailnet.ts.net')throw Error('Original Eglit guest identity required');
 const keyFile=path.join(process.env.APPDATA||path.join(os.homedir(),'AppData/Roaming'),'Aglit AI/app-rsa-key.pem'),held=files.read(keyFile);if(!held)throw Error('Installed original guest private identity unavailable');
 try{const actual=crypto.createPublicKey(crypto.createPrivateKey(held.bytes)).export({type:'spki',format:'der'});if(sha(actual)!==ORIGINAL_PUBLIC_KEY_SHA256||sha(actual)!==binding.guestPublicKeyFingerprint)throw Error('Original guest key differs from registered enrollment');files.unchanged(keyFile,held);}finally{held.bytes.fill(0);}
 const script=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$p=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent());if($sid -cne $r.guestSid -or $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.guestHardwareId){throw 'Original Limited guest profile differs'};[Console]::Write('verified')`;
 const output=execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{input:JSON.stringify(binding),encoding:'utf8',timeout:15000,maxBuffer:4096,stdio:['pipe','pipe','pipe'],env:{...process.env,PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'}});if(output!=='verified')throw Error('Original guest kernel identity unavailable');
 return {deviceId:binding.deviceId,deviceIdentity:{publicKeyFingerprint:ORIGINAL_PUBLIC_KEY_SHA256}};
}
function parseInstalledPacket(packet){
 if(!packet||Object.keys(packet).sort().join(',')!=='certificateBase64,certificateSha256,guestBinding,installedAt,kind,owner,version'||packet.version!==1||packet.kind!=='aglit-installed-original-windows-handoff-v1'||typeof packet.certificateBase64!=='string'||packet.certificateBase64.length>1500000||!/^[a-f0-9]{64}$/.test(packet.certificateSha256||''))throw Error('Installed original physical handoff receipt required');
 const bytes=Buffer.from(packet.certificateBase64,'base64');if(bytes.length>1048576||bytes.toString('base64')!==packet.certificateBase64||sha(bytes)!==packet.certificateSha256)throw Error('Exact physical certificate bytes required');const certificate=JSON.parse(bytes);
 if(certificate.version!==1||certificate.kind!=='aglit-original-windows-pipeline-handoff-v1'||certificate.owner?.deviceId!=='ecc0ab8810cb1ebf'||!same(certificate.owner,packet.owner)||certificate.owner.publicKeyFingerprint!==packet.guestBinding?.guestPublicKeyFingerprint||certificate.nativeSnapshot?.sourceDeviceId!=='ecc0ab8810cb1ebf'||certificate.nativeSnapshot?.runnerId!=='eglit'||certificate.nativeSnapshot?.blockers?.length!==0)throw Error('Original physical handoff evidence differs');
 if(typeof certificate.configurationText!=='string'||Buffer.byteLength(certificate.configurationText)>1048576||sha(certificate.configurationText)!==certificate.configurationSha256)throw Error('Original private configuration bytes differ');
 const {sha256,...snapshot}=certificate.nativeSnapshot;if(sha(Buffer.from(JSON.stringify(snapshot)))!==sha256||certificate.nativeSnapshotSha256!==sha256)throw Error('Original physical native snapshot digest differs');
 if(!Number.isFinite(Date.parse(certificate.retiredAt))||!Number.isFinite(Date.parse(packet.installedAt)))throw Error('Actual retirement/install timestamps required');return {certificate,bytes};
}
function readInstalledOriginalWindowsHandoff(scope){
 const bytes=nativeFiles.heldPrivateBytes(installedFile(),2097152),packet=JSON.parse(bytes),parsed=parseInstalledPacket(packet);assertOriginalGuest(packet.guestBinding);
 if(!scope||scope.deviceId!==packet.owner.deviceId||scope.guestPublicKeyFingerprint!==packet.owner.publicKeyFingerprint||scope.physicalHostDns!==packet.guestBinding.physicalHostDns||scope.vmName!==undefined&&scope.vmName!==packet.guestBinding.vmName)throw Error('Current managed guest scope differs from installed original host handoff');
 return {guestBinding:{...packet.guestBinding},owner:packet.owner,certificateSha256:packet.certificateSha256,installedReceiptSha256:sha(bytes),certificate:parsed.certificate,nativeSnapshot:parsed.certificate.nativeSnapshot};
}
module.exports={assertOriginalGuest,parseInstalledPacket,readInstalledOriginalWindowsHandoff,installedOriginalWindowsHandoffFile:installedFile,originalWindowsHandoffDirectory:root};
