import {app} from 'electron';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash,createPublicKey} from 'node:crypto';
import {parseCustomerManagedWindowsFactorySelector,parseCustomerManagedWindowsFactoryPlan,parseCustomerManagedWindowsFactoryWindowsLicenseAcknowledgment,type CustomerManagedWindowsFactorySelector} from '../../host-setup-shared/src/contracts/customer-managed-windows-factory';
import {customerManagedWindowsRecordNativeClass} from './customer-windows-managed-vbox';
import {readCustomerWindowsNativeFacts,customerWindowsPowerShell} from './customer-windows-native';
import {isCustomerHostRuntime} from './customer-host-runtime';
import {validateCustomerManagedWindowsTransport} from './customer-windows-managed-hyperv';

const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const children=new Set<ReturnType<typeof spawn>>();
export function assertCustomerManagedWindowsFactoryPlansClosed(){if(children.size)throw Error('Owned native factory plan leases remain open');}

function nativeProgram(){return String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'
`+customerManagedWindowsRecordNativeClass+String.raw`
$scope=$null
try{
 $reader=[IO.StreamReader]::new([Console]::OpenStandardInput());$r=$reader.ReadLine()|ConvertFrom-Json
 if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'hostBinding,operationId,requestSha256,sid' -or $r.sid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -or $r.operationId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' -or $r.requestSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Closed native factory selector required'}
 $scope=[AglitManagedVBoxRecords]::new($r.sid)
 function Sha([string]$raw){$h=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($raw)))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
 function Closed($v,[string]$keys){if($null -eq $v -or $v -is [array] -or (@($v.PSObject.Properties.Name|Sort-Object)-join ',') -cne $keys){throw 'Closed original factory data required'}}
 $raw=$scope.ReadFactory($r.operationId,'plan.json');[AglitManagedVBoxRecords]::UniqueKeys($raw)
 if((Sha $raw) -cne $r.requestSha256){throw 'Exact protected factory plan bytes required'}
 $p=$raw|ConvertFrom-Json
 Closed $p 'deviceId,hostBinding,image,kind,operationId,originalHostDns,originalVmId,originalVmName,publicKeyFingerprint,registrySha256,retiredEnrollmentSha256,runtimeSid,version';Closed $p.image 'bytes,sha256'
 if($p.version -ne 1 -or $p.kind -cne 'aglit-managed-windows-employee-prepare-plan-v1' -or $p.operationId -cne $r.operationId -or $p.runtimeSid -cne $r.sid -or $p.hostBinding -cne $r.hostBinding -or $p.originalVmId -cnotmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$' -or $p.originalHostDns -cnotmatch '^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$' -or $p.registrySha256 -cnotmatch '^[a-f0-9]{64}$' -or $p.retiredEnrollmentSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Original factory plan scope required'}
 $registryRaw=$scope.ReadFactory($r.operationId,'registry.json');[AglitManagedVBoxRecords]::UniqueKeys($registryRaw)
 if((Sha $registryRaw) -cne $p.registrySha256){throw 'Reviewed original registry bytes required'}
 $registry=$registryRaw|ConvertFrom-Json;if($registry -isnot [array]){throw 'Original registry array required'}
 $device=@($registry|Where-Object {$_.deviceId -ceq $p.deviceId});if($device.Count -ne 1 -or $device[0].platform -cne 'win' -or $device[0].runtimeTarget -cne 'vm' -or $device[0].rolloutEnabled -ne $true -or $device[0].vmName -cne $p.originalVmName -or $device[0].deviceIdentity.publicKeyFingerprint -cne $p.publicKeyFingerprint){throw 'Original registered managed device required'}
 $dns=if($device[0].rolloutHostDns){$device[0].rolloutHostDns}else{$device[0].dns};if($dns -cne $p.originalHostDns){throw 'Original host assignment required'}
 $retired=$scope.Read(('host-vm-enrollment.retired-'+$p.retiredEnrollmentSha256+'.json'));[AglitManagedVBoxRecords]::UniqueKeys($retired)
 if((Sha $retired) -cne $p.retiredEnrollmentSha256){throw 'Archived original enrollment bytes required'}
 $ack=$scope.ReadFactory($r.operationId,'windows-license-acknowledgment.json');[AglitManagedVBoxRecords]::UniqueKeys($ack)
 $ackValue=$ack|ConvertFrom-Json;Closed $ackValue 'imageSha256,kind,operationId,version,windowsLicenseConfirmed'
 if($ackValue.version -ne 1 -or $ackValue.kind -cne 'aglit-managed-windows-employee-windows-license-acknowledgment-v1' -or $ackValue.operationId -cne $p.operationId -or $ackValue.imageSha256 -cne $p.image.sha256 -or $ackValue.windowsLicenseConfirmed -isnot [bool] -or $ackValue.windowsLicenseConfirmed -ne $true){throw 'Actual operator Windows license acknowledgment required'}
 $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5 -ErrorAction Stop).UUID
 if($hardware -notmatch '^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$' -or ('customer-windows:'+(Sha $hardware.ToLowerInvariant())) -cne $p.hostBinding){throw 'Original physical hardware required'}
 $local=@(Get-NetIPAddress -ErrorAction Stop|ForEach-Object {$_.IPAddress});$assigned=@([Net.Dns]::GetHostAddresses($p.originalHostDns)|ForEach-Object {$_.IPAddressToString})
 if(!@($assigned|Where-Object {$local -contains $_}).Count){throw 'Original registered physical host required'}
 function Assert-RetiredOriginalAbsent {
  $old=@(Get-CimInstance -Namespace root\virtualization\v2 -ClassName Msvm_ComputerSystem -Filter ("Name='"+$p.originalVmId+"'") -OperationTimeoutSec 5 -ErrorAction Stop)
  if($old.Count -or @(Get-CimInstance Win32_Process -Filter "Name='vmwp.exe' OR Name='vmconnect.exe'" -OperationTimeoutSec 5 -ErrorAction Stop).Count){throw 'Original retirement/Hyper-V consumer closure required'}
 }
 Assert-RetiredOriginalAbsent
 $scope.LockFactory();$scope.AssertFactoryVacant()
 $image=$scope.PinFactoryImage($p.operationId,[long]$p.image.bytes,[string]$p.image.sha256);$scope.Current();Assert-RetiredOriginalAbsent
 [Console]::Out.WriteLine(([pscustomobject]@{plan=$raw;retired=$retired;devicePublicKey=$device[0].deviceIdentity.publicKey;licenseAcknowledgment=$ack;imagePath=$image}|ConvertTo-Json -Compress));[Console]::Out.Flush()
 $end=$reader.ReadLineAsync();while(!$end.Wait(1000)){$scope.Current();$scope.AssertFactoryVacant();Assert-RetiredOriginalAbsent}
 if($null -ne $end.Result){throw 'Closed factory lease lifetime required'}
 $scope.Current();$scope.AssertFactoryVacant();Assert-RetiredOriginalAbsent
}catch{exit 1}finally{if($scope){$scope.Dispose()}}
`;}

/** Fixed protected source observation, never a caller-minted factory grant. */
export async function openCustomerManagedWindowsFactoryPlan(value:CustomerManagedWindowsFactorySelector){
 const selector=parseCustomerManagedWindowsFactorySelector(value);
 if(process.platform!=='win32'||!app.isReady()||!isCustomerHostRuntime())throw Error('Installed original Windows Host required');
 const facts=await readCustomerWindowsNativeFacts(),program=nativeProgram();
 if(program.length+customerWindowsPowerShell().length+64>32766)throw Error('Bounded fixed native factory command required');
 const env:NodeJS.ProcessEnv={};for(const name of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
 const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',program],{env,windowsHide:true,stdio:['pipe','pipe','ignore']});
 children.add(child);child.stdin.on('error',()=>{});child.stdout.setEncoding('utf8');
 const stopped=new AbortController();let ended=false,failed=false,code:number|null=null,closing:Promise<void>|undefined;
 const exited=new Promise<void>(resolve=>{child.once('error',()=>{failed=true;stopped.abort();});child.once('close',v=>{code=v;ended=true;children.delete(child);stopped.abort();resolve();});});
 const wait=async(ms:number)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([exited.then(()=>true),new Promise<false>(resolve=>{timer=setTimeout(()=>resolve(false),ms);})]);}finally{if(timer)clearTimeout(timer);}};
 const close=()=>closing??=(async()=>{child.stdin.end();if(!await wait(30000)){child.kill();if(!await wait(5000))throw Error('Native factory source closure unconfirmed');throw Error('Native factory source timed out');}if(failed||code!==0)throw Error('Native factory source revoked');})();
 try{
  const output=await new Promise<string>((resolve,reject)=>{let raw='',size=0;const timer=setTimeout(()=>finish(Error('Native factory source admission timed out')),2*60*60*1000);
   const finish=(error?:Error)=>{clearTimeout(timer);child.stdout.removeListener('data',data);child.removeListener('close',unavailable);child.removeListener('error',unavailable);error?reject(error):resolve(raw.trim());};
   const unavailable=()=>finish(Error('Protected original factory source unavailable'));
   const data=(part:string)=>{size+=Buffer.byteLength(part);raw+=part;if(size>131072)finish(Error('Bounded factory observation required'));else if(raw.includes('\n')){if(raw.slice(raw.indexOf('\n')+1).trim())finish(Error('Closed factory observation required'));else finish();}};
   child.stdout.on('data',data);child.once('close',unavailable);child.once('error',unavailable);child.stdin.write(JSON.stringify({operationId:selector.operationId,requestSha256:selector.requestSha256,sid:facts.sid,hostBinding:facts.hostBinding})+'\n');
  });
  const reply=JSON.parse(output);
  if(!reply||Object.keys(reply).sort().join(',')!=='devicePublicKey,imagePath,licenseAcknowledgment,plan,retired'||['devicePublicKey','imagePath','licenseAcknowledgment','plan','retired'].some(k=>typeof reply[k]!=='string')||hash(reply.plan)!==selector.requestSha256)throw Error('Actual protected factory observation required');
  const plan=parseCustomerManagedWindowsFactoryPlan(JSON.parse(reply.plan)),ack=parseCustomerManagedWindowsFactoryWindowsLicenseAcknowledgment(JSON.parse(reply.licenseAcknowledgment),plan),old=JSON.parse(reply.retired);
  const oldKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,vmId,vmName';
  if(!old||Array.isArray(old)||![oldKeys,oldKeys.replace(',vmId,',',transport,vmId,')].includes(Object.keys(old).sort().join(','))||old.kind!=='aglit-managed-windows-hyperv-enrollment-v1'||typeof old.registrySha256!=='string'||!/^[a-f0-9]{64}$/.test(old.registrySha256)||hash(reply.retired)!==plan.retiredEnrollmentSha256)throw Error('Closed archived original factory identity required');
  if(old.transport!==undefined)validateCustomerManagedWindowsTransport(old.transport,plan.publicKeyFingerprint);
  for(const key of ['deviceId','hostBinding','originalHostDns','publicKeyFingerprint','runtimeSid'] as const)if(old[key]!==plan[key])throw Error('Original factory identity changed');
  if(old.vmId!==plan.originalVmId||old.vmName!==plan.originalVmName||plan.runtimeSid!==facts.sid||plan.hostBinding!==facts.hostBinding||plan.operationId!==selector.operationId)throw Error('Original factory native scope changed');
  const key=createPublicKey(reply.devicePublicKey);if(key.asymmetricKeyType!=='rsa'||(key.asymmetricKeyDetails?.modulusLength??0)<2048||hash(key.export({format:'der',type:'spki'}))!==plan.publicKeyFingerprint)throw Error('Original registered RSA identity required');
  if(!path.win32.isAbsolute(reply.imagePath)||path.win32.normalize(reply.imagePath)!==reply.imagePath||!reply.imagePath.endsWith('\\employee-prepares\\'+plan.operationId+'\\windows11.iso'))throw Error('Fixed protected Windows image required');
  if(ended||failed)throw Error('Protected factory source detached');
  return Object.freeze({plan,imagePath:reply.imagePath as string,licenseAcknowledgment:ack,signal:stopped.signal,assertLive:()=>{if(ended||closing||stopped.signal.aborted||!isCustomerHostRuntime())throw Error('Original factory source lease revoked');},close});
 }catch(error){try{await close();}catch{}throw error;}
}
