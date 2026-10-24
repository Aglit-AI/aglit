import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {app} from 'electron';
import {spawn} from 'node:child_process';
import {parseCustomerManagedWindowsVBoxEnrollment,type CustomerManagedWindowsVBoxEnrollment} from '../../host-setup-shared/src/contracts/customer-managed-windows-vbox';
import {isCustomerHostRuntime} from './customer-host-runtime';
import {readCustomerWindowsNativeFacts,customerWindowsPowerShell} from './customer-windows-native';
import {CustomerWindowsGuestCustody as LegacyVBoxCustody,type CustomerWindowsCustody,runCustomerWindowsVerification} from './customer-windows-guest-custody';
import {validateCustomerManagedWindowsTransport,readCustomerManagedWindowsHyperV} from './customer-windows-managed-hyperv';
import {managedWindowsRetiredHyperVAbsenceClient,managedWindowsRetiredHyperVAccessDeniedCheck} from './customer-windows-managed-vm-broker';

/** Main-owned administrative pins. Metadata is never a guest, account or SDK grant. */
export interface CustomerManagedWindowsVBoxBinding {
 readonly enrollment:Readonly<CustomerManagedWindowsVBoxEnrollment>;
 assertLive():Promise<void>;
 /** Cheap revocation checks after the actual signed/native relay handshake. */
 assertLeaseLive():Promise<void>;
}
export interface CustomerManagedWindowsVBoxState {
 enrollment:Readonly<CustomerManagedWindowsVBoxEnrollment>;
 enrollmentSha256:string;
 binding:CustomerManagedWindowsVBoxBinding;
 state:'host-enrolled';power:'running'|'stopped'|'other';runtimeReady:false;guestTransportAvailable:true;
}
const bindings=new WeakSet<object>();
const nativeCustody=new WeakMap<object,CustomerWindowsCustody>();
type NativeRecordLease={assertLive():void;close():Promise<void>;onInvalidated(listener:()=>void):()=>void;signal:AbortSignal};
const recordLeases=new WeakMap<object,Set<NativeRecordLease>>();
const recordChildren=new Set<ReturnType<typeof spawn>>();
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const hash=/^[a-f0-9]{64}$/;

/** Dispatch hints grant nothing: each selected adapter repeats native admission.
 * Unknown or unreadable administrative state must never fall into fresh setup. */
export async function readCustomerManagedWindowsEnrollment(){
 if(process.platform!=='win32')return null;
 const kind=await runCustomerWindowsVerification(String.raw`
$ErrorActionPreference='Stop'
$file=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\managed\host-vm-enrollment.json'
if(!(Test-Path -LiteralPath $file -ErrorAction Stop)){[Console]::Write('absent');exit}
$item=Get-Item -LiteralPath $file -Force -ErrorAction Stop
if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt 32768){throw 'Bounded managed enrollment required'}
$v=[IO.File]::ReadAllText($file)|ConvertFrom-Json
if($v.kind -cnotin @('aglit-managed-windows-vbox-enrollment-v1','aglit-managed-windows-hyperv-enrollment-v1')){throw 'Supported closed managed enrollment required'}
[Console]::Write($v.kind)
`);
 if(kind==='absent')return null;
 if(kind==='aglit-managed-windows-vbox-enrollment-v1')return readCustomerManagedWindowsVBox();
 if(kind==='aglit-managed-windows-hyperv-enrollment-v1'){
  const actual=await readCustomerManagedWindowsHyperV();if(!actual)throw Error('Original managed enrollment disappeared');return actual;
 }
 throw Error('Actual original managed enrollment required');
}

// Both fixed records and their protected parents remain held through the native
// host/address/retired-UUID observations. There are no writable path inputs.
const readRecords=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'hostBinding,sid'){throw 'Closed native managed scope required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $r.sid){throw 'Original managed runtime account required'}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Collections.Generic;using System.Security.AccessControl;using System.Runtime.InteropServices;using System.Security.Cryptography;using Microsoft.Win32.SafeHandles;
public sealed class AglitManagedVBoxRecords:IDisposable {
 [StructLayout(LayoutKind.Sequential)]struct Info{public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr d,uint c,uint f,IntPtr t);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder b,uint n,uint f);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityInfo(SafeFileHandle h,uint t,uint f,out IntPtr o,out IntPtr g,out IntPtr d,out IntPtr s,out IntPtr p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityDescriptorLength(IntPtr p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr p);
 readonly string sid,root;readonly List<SafeFileHandle> parents=new List<SafeFileHandle>();readonly Dictionary<SafeFileHandle,string> parentNames=new Dictionary<SafeFileHandle,string>(),protectedParents=new Dictionary<SafeFileHandle,string>();readonly List<FileStream> files=new List<FileStream>();readonly List<string> names=new List<string>(),security=new List<string>();
 static void Need(bool b){if(!b)throw new IOException("Original protected managed records required");}
 static string Hash(byte[] b){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(b)).Replace("-","").ToLowerInvariant();}
 static Info Meta(SafeFileHandle h){Info i=default(Info);Need(!h.IsInvalid&&GetFileInformationByHandle(h,out i)&&(i.Attributes&0x400)==0);return i;}
 static string Name(SafeFileHandle h){var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(h,b,32768,0);Need(n>0&&n<32768&&b.ToString().StartsWith(@"\\?\",StringComparison.Ordinal));return b.ToString().Substring(4);}
 static byte[] Security(SafeFileHandle h){IntPtr o,g,d,s,p;Need(GetSecurityInfo(h,1,7,out o,out g,out d,out s,out p)==0&&p!=IntPtr.Zero);try{uint n=GetSecurityDescriptorLength(p);Need(n>=20&&n<=65536);var b=new byte[n];Marshal.Copy(p,b,0,(int)n);return b;}finally{LocalFree(p);}}
 void Protected(SafeFileHandle h){var d=new RawSecurityDescriptor(Security(h),0);Need(d.Owner!=null&&(d.Owner.Value=="S-1-5-32-544"||d.Owner.Value=="S-1-5-18")&&(d.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0&&d.DiscretionaryAcl!=null);uint writes=(uint)(FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership)|0x50000000;foreach(GenericAce raw in d.DiscretionaryAcl){var a=raw as CommonAce;Need(a!=null&&a.AceQualifier==AceQualifier.AccessAllowed&&!a.IsCallback&&a.OpaqueLength==0);string who=a.SecurityIdentifier.Value;Need(who=="S-1-5-32-544"||who=="S-1-5-18"||who==sid&&((uint)a.AccessMask&writes)==0);}}
 public AglitManagedVBoxRecords(string runtimeSid){sid=runtimeSid;root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"Aglit AI Host Controller","managed");try{string p=root;while(!String.IsNullOrEmpty(p)){var h=CreateFile(p,0x20080,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero);parents.Add(h);parentNames.Add(h,p);Need((Meta(h).Attributes&0x10)!=0&&String.Equals(Name(h),p,StringComparison.OrdinalIgnoreCase));string next=Path.GetDirectoryName(p);if(next==p)break;p=next;}Need(parents.Count>=3);for(int i=0;i<2;i++){Protected(parents[i]);protectedParents.Add(parents[i],Hash(Security(parents[i])));}}catch{Dispose();throw;}}
 public string Read(string leaf){Need(leaf=="host-vm-enrollment.json"||System.Text.RegularExpressions.Regex.IsMatch(leaf,@"^host-vm-enrollment\.retired-[a-f0-9]{64}\.json$"));string p=Path.Combine(root,leaf);var h=CreateFile(p,0x20081,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{Info i=Meta(h);Need((i.Attributes&0x10)==0&&i.Links==1&&i.HighSize==0&&i.LowSize>0&&i.LowSize<=32768&&String.Equals(Name(h),p,StringComparison.OrdinalIgnoreCase));Protected(h);var stream=new FileStream(h,FileAccess.Read,4096,false);files.Add(stream);names.Add(p);security.Add(Hash(Security(h)));var bytes=new byte[i.LowSize];int at=0;while(at<bytes.Length){int n=stream.Read(bytes,at,bytes.Length-at);Need(n>0);at+=n;}return new UTF8Encoding(false,true).GetString(bytes);}catch{if(!h.IsClosed&&!files.Exists(f=>f.SafeFileHandle==h))h.Dispose();throw;}}
 public string Operation(string operation){Need(System.Text.RegularExpressions.Regex.IsMatch(operation,@"^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$"));string p=root;foreach(string leaf in new[]{"employee-restores",operation}){p=Path.Combine(p,leaf);var h=CreateFile(p,0x20080,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{Need((Meta(h).Attributes&0x10)!=0&&String.Equals(Name(h),p,StringComparison.OrdinalIgnoreCase));Protected(h);parents.Add(h);parentNames.Add(h,p);protectedParents.Add(h,Hash(Security(h)));}catch{h.Dispose();throw;}}return p;}
 FileStream OperationFile(string operation,string leaf,long maximum){Need(leaf=="plan.json"||leaf=="payload.zip");string p=Path.Combine(Operation(operation),leaf);var h=CreateFile(p,0x20081,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{var i=Meta(h);long n=((long)i.HighSize<<32)|i.LowSize;Need((i.Attributes&0x10)==0&&i.Links==1&&n>0&&n<=maximum&&String.Equals(Name(h),p,StringComparison.OrdinalIgnoreCase));Protected(h);var stream=new FileStream(h,FileAccess.Read,65536,false);files.Add(stream);names.Add(p);security.Add(Hash(Security(h)));return stream;}catch{if(!h.IsClosed&&!files.Exists(f=>f.SafeFileHandle==h))h.Dispose();throw;}}
 public string ReadPlan(string operation){var stream=OperationFile(operation,"plan.json",65536);var bytes=new byte[(int)stream.Length];int at=0;while(at<bytes.Length){int n=stream.Read(bytes,at,bytes.Length-at);Need(n>0);at+=n;}return new UTF8Encoding(false,true).GetString(bytes);}
 public void PinPayload(string operation,long bytes,string sha256){Need(bytes>0&&bytes<=1099511627776&&System.Text.RegularExpressions.Regex.IsMatch(sha256,@"^[a-f0-9]{64}$"));var stream=OperationFile(operation,"payload.zip",bytes);Need(stream.Length==bytes);using(var hash=SHA256.Create())Need(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()==sha256);}
 void ProtectedParent(string p){var h=CreateFile(p,0x20080,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{Need((Meta(h).Attributes&0x10)!=0&&String.Equals(Name(h),p,StringComparison.OrdinalIgnoreCase));Protected(h);parents.Add(h);parentNames.Add(h,p);protectedParents.Add(h,Hash(Security(h)));}catch{h.Dispose();throw;}}
 FileStream FactoryFile(string operation,string leaf,long maximum){Need(System.Text.RegularExpressions.Regex.IsMatch(operation,@"^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$")&&(leaf=="plan.json"||leaf=="registry.json"||leaf=="windows11.iso"||leaf=="windows-license-acknowledgment.json"));string p=Path.Combine(root,"employee-prepares");ProtectedParent(p);p=Path.Combine(p,operation);ProtectedParent(p);p=Path.Combine(p,leaf);var h=CreateFile(p,0x20081,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{var i=Meta(h);long n=((long)i.HighSize<<32)|i.LowSize;Need((i.Attributes&0x10)==0&&i.Links==1&&n>0&&n<=maximum&&String.Equals(Name(h),p,StringComparison.OrdinalIgnoreCase));Protected(h);var stream=new FileStream(h,FileAccess.Read,65536,false);files.Add(stream);names.Add(p);security.Add(Hash(Security(h)));return stream;}catch{if(!h.IsClosed&&!files.Exists(f=>f.SafeFileHandle==h))h.Dispose();throw;}}
 public string ReadFactory(string operation,string leaf){Need(leaf=="plan.json"||leaf=="registry.json"||leaf=="windows-license-acknowledgment.json");var stream=FactoryFile(operation,leaf,leaf=="registry.json"?4194304:65536);var bytes=new byte[(int)stream.Length];int at=0;while(at<bytes.Length){int n=stream.Read(bytes,at,bytes.Length-at);Need(n>0);at+=n;}return new UTF8Encoding(false,true).GetString(bytes);}
 public string PinFactoryImage(string operation,long bytes,string sha256){Need(bytes>=1073741824&&bytes<=17179869184&&System.Text.RegularExpressions.Regex.IsMatch(sha256,@"^[a-f0-9]{64}$"));var stream=FactoryFile(operation,"windows11.iso",bytes);Need(stream.Length==bytes);using(var hash=SHA256.Create())Need(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()==sha256);return names[names.Count-1];}
 static void Absent(string p){var h=CreateFile(p,0x80,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero);int error=Marshal.GetLastWin32Error();bool absent=h.IsInvalid;h.Dispose();Need(absent&&error==2);}
 public void AssertFactoryVacant(){Absent(Path.Combine(root,"host-vm-enrollment.json"));Absent(Path.Combine(Path.GetDirectoryName(root),"customer-qualification-maintenance","active.json"));}
 public void LockFactory(){string p=Path.Combine(Path.GetDirectoryName(root),"customer-qualification-maintenance");ProtectedParent(p);AssertFactoryVacant();p=Path.Combine(p,"maintenance.lock");var h=CreateFile(p,0x20081,0,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{var i=Meta(h);Need((i.Attributes&0x10)==0&&i.Links==1&&i.HighSize==0&&i.LowSize==1&&String.Equals(Name(h),p,StringComparison.OrdinalIgnoreCase));Protected(h);var stream=new FileStream(h,FileAccess.Read,4096,false);files.Add(stream);names.Add(p);security.Add(Hash(Security(h)));Need(stream.ReadByte()==1);Current();AssertFactoryVacant();}catch{if(!h.IsClosed&&!files.Exists(f=>f.SafeFileHandle==h))h.Dispose();throw;}}
 public void Current(){foreach(var p in parentNames)Need((Meta(p.Key).Attributes&0x10)!=0&&String.Equals(Name(p.Key),p.Value,StringComparison.OrdinalIgnoreCase));foreach(var p in protectedParents){Need(Hash(Security(p.Key))==p.Value);Protected(p.Key);}for(int i=0;i<files.Count;i++){var h=files[i].SafeFileHandle;Need(String.Equals(Name(h),names[i],StringComparison.OrdinalIgnoreCase)&&Meta(h).Links==1&&Hash(Security(h))==security[i]);Protected(h);}}
 public static void UniqueKeys(string raw){var stack=new Stack<HashSet<string>>();for(int i=0;i<raw.Length;i++){if(raw[i]=='{')stack.Push(new HashSet<string>(StringComparer.OrdinalIgnoreCase));else if(raw[i]=='}'){Need(stack.Count>0);stack.Pop();}else if(raw[i]=='"'){int start=++i;bool escaped=false;for(;i<raw.Length;i++){if(raw[i]=='\\'){escaped=true;i++;continue;}if(raw[i]=='"')break;}Need(i<raw.Length);int end=i+1;while(end<raw.Length&&Char.IsWhiteSpace(raw[end]))end++;if(end<raw.Length&&raw[end]==':')Need(stack.Count>0&&!escaped&&stack.Peek().Add(raw.Substring(start,i-start)));}}Need(stack.Count==0);}
 public void Dispose(){foreach(var f in files)f.Dispose();files.Clear();foreach(var p in parents)p.Dispose();parents.Clear();}
}
'@
$scope=$null
try{
 $scope=[AglitManagedVBoxRecords]::new($sid)
 $raw=$scope.Read('host-vm-enrollment.json');[AglitManagedVBoxRecords]::UniqueKeys($raw);$record=$raw|ConvertFrom-Json
 if($record.kind -cne 'aglit-managed-windows-vbox-enrollment-v1' -or $record.retiredEnrollmentSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Closed managed VBox record required'}
 $oldRaw=$scope.Read(('host-vm-enrollment.retired-'+$record.retiredEnrollmentSha256+'.json'));[AglitManagedVBoxRecords]::UniqueKeys($oldRaw)
 $old=$oldRaw|ConvertFrom-Json
 $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5 -ErrorAction Stop).UUID
 if(!$hardware -or $hardware -eq '00000000-0000-0000-0000-000000000000'){throw 'Original physical hardware required'}
 $sha=[Security.Cryptography.SHA256]::Create()
 try{$binding='customer-windows:'+([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($hardware.ToLowerInvariant())))).Replace('-','').ToLowerInvariant();$oldHash=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($oldRaw)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
 if($binding -cne $r.hostBinding -or $record.hostBinding -cne $binding -or $record.runtimeSid -cne $sid -or $oldHash -cne $record.retiredEnrollmentSha256){throw 'Original physical host and archived bytes required'}
 if($record.originalHostDns -cnotmatch '^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$' -or $record.originalVmId -cnotmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'){throw 'Original host and VM selectors required'}
 $local=@(Get-NetIPAddress -ErrorAction Stop|ForEach-Object {$_.IPAddress});$assigned=@([Net.Dns]::GetHostAddresses($record.originalHostDns)|ForEach-Object {$_.IPAddressToString})
 if(!@($assigned|Where-Object {$local -contains $_}).Count){throw 'Original registered physical host required'}
 __ACCESS_DENIED_CHECK__
 $original=@()
 try{$original=@(Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter ("Name='"+$record.originalVmId+"'") -OperationTimeoutSec 5 -ErrorAction Stop)}
 catch{
  if(!(Test-AglitRetiredHyperVAccessDenied $_)){throw}
  $file=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\managed\host-vm-enrollment.json'
  $observed=&{__ABSENCE_CLIENT__}
  if($observed.kind -cne 'aglit-retired-hyperv-absence-v1' -or $observed.originalObjectState -cne 'absent'){throw 'Actual native historical UUID absence required'}
 }
 if($original.Count){throw 'Retired original Hyper-V object reappeared'}
 $scope.Current();[pscustomobject]@{directory=(Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\managed');record=$raw;retired=$oldRaw}|ConvertTo-Json -Compress
}finally{if($scope){$scope.Dispose()}}
`.replace('__ACCESS_DENIED_CHECK__',()=>managedWindowsRetiredHyperVAccessDeniedCheck).replace('__ABSENCE_CLIENT__',()=>managedWindowsRetiredHyperVAbsenceClient);

/** Trusted literal reused by the headless protected-plan coordinator. */
export const customerManagedWindowsRecordNativeClass=readRecords.slice(readRecords.indexOf('Add-Type -TypeDefinition'),readRecords.indexOf('\n$scope=$null'));

type Snapshot={file:string;stamp:string;sha256:string;maximum:number};
const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.nlink,s.size,s.mode,s.mtimeMs,s.ctimeMs].join(':');
async function snapshot(file:string,maximum:number,expected?:string):Promise<Snapshot>{
 const before=await fs.promises.lstat(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>maximum||(await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())throw Error('Original bounded native file required');
 const fd=await fs.promises.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{if(stamp(await fd.stat())!==stamp(before))throw Error('Native file changed');const bytes=await fd.readFile();try{const sha256=digest(bytes);if(expected&&sha256!==expected||stamp(await fd.stat())!==stamp(before)||stamp(await fs.promises.lstat(file))!==stamp(before))throw Error('Original native bytes changed');return{file,stamp:stamp(before),sha256,maximum};}finally{bytes.fill(0);}}finally{await fd.close();}
}
function assertRetired(value:unknown,record:CustomerManagedWindowsVBoxEnrollment):void{
 const v=value as Record<string,unknown>;
 const keys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,vmId,vmName';
 if(!v||typeof v!=='object'||Array.isArray(v)||![keys,keys.replace(',vmId,',',transport,vmId,')].includes(Object.keys(v).sort().join(','))||v.kind!=='aglit-managed-windows-hyperv-enrollment-v1'||!hash.test(String(v.registrySha256)))throw Error('Closed original retirement record required');
 for(const key of ['hostBinding','runtimeSid','originalHostDns','deviceId','publicKeyFingerprint'] as const)if(v[key]!==record[key])throw Error('Original registered employee binding changed');
 if(v.vmId!==record.originalVmId||v.vmName!==record.originalVmName||v.vmId===record.vmId)throw Error('Distinct genuine replacement required');
 if(v.transport!==undefined)validateCustomerManagedWindowsTransport(v.transport,record.publicKeyFingerprint);
}
function custody():CustomerWindowsCustody{
 return new LegacyVBoxCustody({profile:app.getPath('userData'),assertRuntime:()=>{if(!isCustomerHostRuntime())throw Error('Installed native managed host required');},assertConsent:async()=>{throw Error('Managed adoption grants no VM lifetime operation');},selectWindowsImage:async()=>{throw Error('Managed adoption grants no factory operation');}});
}
async function nativeRecords(){
 const facts=await readCustomerWindowsNativeFacts();
 // Both closed records admit up to 32 KiB. Keep this distinct from the generic
 // native scalar observer's 4 KiB cap, with an independently bounded response.
 const output=await new Promise<string>((resolve,reject)=>{
  const env:NodeJS.ProcessEnv={};for(const name of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
  const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',readRecords],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let value='',bytes=0,failed=false;child.stdout.setEncoding('utf8');child.stderr.resume();child.stdin.on('error',()=>{});
  const timer=setTimeout(()=>{failed=true;child.kill();},30000);
  child.stdout.on('data',(part:string)=>{bytes+=Buffer.byteLength(part);if(bytes>131072){failed=true;child.kill();}else value+=part;});
  child.once('error',()=>{failed=true;});child.once('close',code=>{clearTimeout(timer);code===0&&!failed?resolve(value.trim()):reject(Error('Actual protected managed records unavailable'));});
  child.stdin.end(JSON.stringify({sid:facts.sid,hostBinding:facts.hostBinding}));
 });
 const raw=JSON.parse(output);
 if(!raw||Object.keys(raw).sort().join(',')!=='directory,record,retired'||typeof raw.directory!=='string'||!path.win32.isAbsolute(raw.directory)||path.win32.normalize(raw.directory)!==raw.directory||!raw.directory.endsWith('\\Aglit AI Host Controller\\managed')||typeof raw.record!=='string'||typeof raw.retired!=='string')throw Error('Actual protected managed record proof required');
 const enrollment=parseCustomerManagedWindowsVBoxEnrollment(JSON.parse(raw.record));
 assertRetired(JSON.parse(raw.retired),enrollment);
 if(enrollment.hostBinding!==facts.hostBinding||enrollment.runtimeSid!==facts.sid||digest(Buffer.from(raw.retired))!==enrollment.retiredEnrollmentSha256)throw Error('Original managed host changed');
 return{facts,enrollment,directory:raw.directory as string,recordSha256:digest(Buffer.from(raw.record))};
}
/** Minted only by native original-host, administrative and real VBox admission. */
export async function readCustomerManagedWindowsVBox():Promise<CustomerManagedWindowsVBoxState>{
 if(process.platform!=='win32'||!isCustomerHostRuntime())throw Error('Installed Windows Host required');
 const admitted=await nativeRecords(),enrollment=admitted.enrollment,vm=custody();
 const owner=await vm.ownerRecord();
 if(owner.sid!==enrollment.runtimeSid||owner.hostBinding!==enrollment.hostBinding||owner.installationId!==enrollment.installationId||owner.vmId!==enrollment.vmId||owner.imageSha256!==enrollment.imageSha256)throw Error('Actual Host-owned VBox replacement required');
 const paths=await vm.ownedPaths();
 const directory=admitted.directory;
 const snapshots=await Promise.all([
  snapshot(path.win32.join(directory,'host-vm-enrollment.json'),32768,admitted.recordSha256),
  snapshot(path.win32.join(directory,'host-vm-enrollment.retired-'+enrollment.retiredEnrollmentSha256+'.json'),32768,enrollment.retiredEnrollmentSha256),
  snapshot(path.win32.join(paths.root,'current.json'),4096,enrollment.currentSha256),
  snapshot(path.win32.join(paths.root,'guest-provisioning.dpapi'),16384,enrollment.provisioningSha256),
 ]);
 const assertLeaseLive=async()=>{
  if(!isCustomerHostRuntime())throw Error('Original native Host owner unavailable');
  for(const lease of recordLeases.get(binding)??[])lease.assertLive();
  for(const expected of snapshots){const actual=await snapshot(expected.file,expected.maximum,expected.sha256);if(actual.stamp!==expected.stamp)throw Error('Original managed custody revoked');}
 };
 const binding:CustomerManagedWindowsVBoxBinding=Object.freeze({enrollment,assertLeaseLive,assertLive:async()=>{
  await assertLeaseLive();const current=await nativeRecords();
  if(current.recordSha256!==admitted.recordSha256||JSON.stringify(current.enrollment)!==JSON.stringify(enrollment)||JSON.stringify(await vm.ownerRecord())!==JSON.stringify(owner))throw Error('Original native managed VBox binding changed');
  await assertLeaseLive();
 }});
 bindings.add(binding);nativeCustody.set(binding,vm);
 await binding.assertLive();const actual=await vm.inspect();
 if(actual.vmId!==enrollment.vmId||actual.state!=='setup')throw Error('Original native VBox state changed');
 return{enrollment,enrollmentSha256:admitted.recordSha256,binding,state:'host-enrolled',power:actual.runtime==='running'?'running':'other',runtimeReady:false,guestTransportAvailable:true};
}
export async function assertCustomerManagedWindowsVBoxBinding(binding:CustomerManagedWindowsVBoxBinding):Promise<void>{
 if(!bindings.has(binding))throw Error('Native managed VBox admission capability required');
 await binding.assertLive();
}
export function customerManagedWindowsVBoxCustody(binding:CustomerManagedWindowsVBoxBinding):CustomerWindowsCustody{
 if(!bindings.has(binding))throw Error('Native managed VBox admission capability required');
 const value=nativeCustody.get(binding);if(!value)throw Error('Original native VBox custody required');return value;
}

const pinRecords=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
`+customerManagedWindowsRecordNativeClass+String.raw`
$scope=$null
try{
 $reader=[IO.StreamReader]::new([Console]::OpenStandardInput());$r=$reader.ReadLine()|ConvertFrom-Json
 if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'recordSha256,retiredSha256,sid' -or $r.recordSha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.retiredSha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.sid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){throw 'Closed native record lease required'}
 $scope=[AglitManagedVBoxRecords]::new($r.sid);$current=$scope.Read('host-vm-enrollment.json');$old=$scope.Read(('host-vm-enrollment.retired-'+$r.retiredSha256+'.json'))
 $hash=[Security.Cryptography.SHA256]::Create()
 try{foreach($pair in @(@{raw=$current;sha=$r.recordSha256},@{raw=$old;sha=$r.retiredSha256})){if(([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($pair.raw)))).Replace('-','').ToLowerInvariant() -cne $pair.sha){throw 'Original administrative bytes changed'}}}finally{$hash.Dispose()}
 $scope.Current();[Console]::Out.WriteLine('pinned');[Console]::Out.Flush();$end=$reader.ReadLineAsync()
 while(!$end.Wait(1000)){$scope.Current()}
 if($null -ne $end.Result){throw 'Closed native record lease lifetime required'}
 $scope.Current()
}catch{exit 1}finally{if($scope){$scope.Dispose()}}
`;

/** Keeps actual protected records and their security identities alive for a
 * runtime operation/viewer. Revocation settles only this native helper. */
export async function pinCustomerManagedWindowsVBoxBinding(binding:CustomerManagedWindowsVBoxBinding):Promise<NativeRecordLease>{
 await assertCustomerManagedWindowsVBoxBinding(binding);
 const actual=await nativeRecords();
 if(JSON.stringify(actual.enrollment)!==JSON.stringify(binding.enrollment))throw Error('Original native enrollment changed');
 const env:NodeJS.ProcessEnv={};for(const name of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
 const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',pinRecords],{env,windowsHide:true,stdio:['pipe','pipe','ignore']});
 recordChildren.add(child);child.stdin.on('error',()=>{});
 const stopped=new AbortController(),listeners=new Set<()=>void>();let ended=false,failed=false,code:number|null=null,closing:Promise<void>|undefined;
 const invalidate=()=>{stopped.abort();for(const listener of listeners){try{listener();}catch{}}};
 const exited=new Promise<void>(resolve=>{child.once('error',()=>{failed=true;invalidate();});child.once('close',value=>{ended=true;code=value;recordChildren.delete(child);invalidate();resolve();});});
 const wait=async(ms:number)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([exited.then(()=>true),new Promise<false>(resolve=>{timer=setTimeout(()=>resolve(false),ms);})]);}finally{if(timer)clearTimeout(timer);}};
 let lease:NativeRecordLease;
 const close=()=>closing??=(async()=>{recordLeases.get(binding)?.delete(lease);child.stdin.end();if(!await wait(10000)){child.kill();if(!await wait(5000))throw Error('Protected record lease closure unconfirmed');throw Error('Protected record lease timed out');}if(failed||code!==0)throw Error('Protected record lease revoked');})();
 try{
  await new Promise<void>((resolve,reject)=>{let output='';const timer=setTimeout(()=>finish(Error('Protected record lease unavailable')),20000);
   const finish=(error?:Error)=>{clearTimeout(timer);child.stdout.removeListener('data',data);child.removeListener('close',unavailable);child.removeListener('error',unavailable);error?reject(error):resolve();};
   const unavailable=()=>finish(Error('Protected record lease unavailable'));
   const data=(bytes:Buffer)=>{output+=bytes.toString('utf8');if(output.length>64)finish(Error('Protected record lease unavailable'));else if(output.includes('\n'))output.trim()==='pinned'?finish():finish(Error('Protected record lease unavailable'));};
   child.stdout.on('data',data);child.once('close',unavailable);child.once('error',unavailable);child.stdin.write(JSON.stringify({sid:binding.enrollment.runtimeSid,recordSha256:actual.recordSha256,retiredSha256:binding.enrollment.retiredEnrollmentSha256})+'\n');
  });
  if(ended||failed)throw Error('Original native record lease unavailable');
  lease={assertLive:()=>{if(ended||closing||stopped.signal.aborted)throw Error('Original protected record lease revoked');},signal:stopped.signal,onInvalidated:listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};},close};
  let active=recordLeases.get(binding);if(!active){active=new Set();recordLeases.set(binding,active);}active.add(lease);return lease;
 }catch(error){try{await close();}catch{}throw error;}
}
export function assertCustomerManagedWindowsVBoxBindingsClosed():void{if(recordChildren.size)throw Error('Owned protected record leases remain open');}
