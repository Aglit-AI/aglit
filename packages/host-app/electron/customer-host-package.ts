import {windowsProfileAcl,prepareWindowsProfileAclBinding} from './customer-windows-profile-acl';
import storeIdentity from '../windows-store-identity.json';
import { selectCustomerHostNamespace } from '../../host-setup-shared/src/contracts/customer-host-environment';
import fs from 'node:fs';
import path from 'node:path';
import { userInfo } from 'node:os';
import { execFileSync } from 'node:child_process';
import { customerWindowsPowerShellEnvironment } from './customer-windows-native';
import { customerMiniComputerArgument } from '../../host-setup-shared/src/contracts/customer-mini-computers';
import { customerMiniComputers } from './customer-mini-computers';

export const CUSTOMER_HOST_PROFILE_NAME = 'Aglit Customer Host';
/** Immutable native build flavor selects a container, never device authority. */
export function customerMacStoreMode():boolean {return process.platform==='darwin'&&(process as NodeJS.Process&{readonly mas?:boolean}).mas===true;}
/** Native package selection only; package IDs grant no device or SDK authority. */
export function customerWindowsStoreMode(): 'store' | 'local-test' | undefined {
  if(process.platform!=='win32'||process.windowsStore!==true)return;
  const packageName=path.basename(path.dirname(path.dirname(process.execPath)));
  for(const [suffix,mode] of [['','store'],['.Development','local-test']] as const){
    const prefix=storeIdentity.identityName+suffix+'_';
    if(packageName.startsWith(prefix)&&/^\d+\.\d+\.\d+\.\d+_x64__[a-z0-9]{13}$/.test(packageName.slice(prefix.length)))return mode;
  }
}
export function isCustomerWindowsStoreDevelopment(): boolean {
  return customerWindowsStoreMode()==='local-test';
}

let configuredProfile: string | undefined;
let nativeWindowsPackageRoot: string | undefined;
/** Native OS package witness established before Host storage is opened. */
export function isNativeCustomerWindowsPackageResources(root:string):boolean {
  return nativeWindowsPackageRoot!==undefined&&path.resolve(root).toLowerCase()===path.join(nativeWindowsPackageRoot,'app','resources').toLowerCase();
}
let configuredNamespace: ReturnType<typeof selectCustomerHostNamespace> | undefined;
export function customerHostNamespace() {
  if (!configuredNamespace) throw Error('Original configured Host namespace required');
  return configuredNamespace;
}
let profileWasAbsent = false;
export function customerHostConfiguredProfile(): string | undefined { return configuredProfile; }
/** A native pre-creation observation, never a caller's fresh-install flag. */
export function customerHostProfileCreationWitness() {
  if (!configuredProfile || !isPrivateCustomerProfile(configuredProfile)) throw Error('Original private customer profile required');
  return Object.freeze({ profile: configuredProfile, absentBeforeConfiguration: profileWasAbsent });
}
/** Before any Windows logging/storage creation. Creates only the exact native
 * user's new host directory; an existing directory must already be private. */
// Shared OS identity checks admit only the current process package resources.
const nativeCustomerStoreIdentityScript=String.raw` if($r.storeMode -cnotin @('store','local-test') -or $r.pid -isnot [int] -or $r.pid -lt 2 -or $r.packageFullName -isnot [string] -or $r.packageFullName.Length -gt 256){throw 'Typed native Store profile required'}
 $self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
 if($self.ParentProcessId -ne $r.pid){throw 'Original native profile caller required'}
 Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class AglitCustomerStoreIdentity {
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern int GetPackageFullName(IntPtr process,ref uint length,StringBuilder name);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern int GetPackagePathByFullName(string name,ref uint length,StringBuilder path);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr process);
 public static string Read(uint pid){IntPtr h=OpenProcess(0x1000,false,pid);if(h==IntPtr.Zero)throw new InvalidOperationException("Native package process unavailable");try{uint n=0;int c=GetPackageFullName(h,ref n,null);if(c!=122||n>1024)throw new InvalidOperationException("Native package identity required");var result=new StringBuilder((int)n);if(GetPackageFullName(h,ref n,result)!=0)throw new InvalidOperationException("Native package identity unavailable");return result.ToString();}finally{CloseHandle(h);}}
 public static string Root(string name){uint n=0;if(GetPackagePathByFullName(name,ref n,null)!=122||n>32768)throw new InvalidOperationException("Native package root required");var result=new StringBuilder((int)n);if(GetPackagePathByFullName(name,ref n,result)!=0)throw new InvalidOperationException("Native package root unavailable");return result.ToString();}
}
'@
 if([AglitCustomerStoreIdentity]::Read($r.pid) -cne $r.packageFullName){throw 'Original native Store package required'}
 if($r.packageRoot -isnot [string] -or [AglitCustomerStoreIdentity]::Root($r.packageFullName) -ine $r.packageRoot){throw 'Original native Store install root required'}`;
function attestNativeCustomerWindowsPackageRoot():void {
  const storeMode=customerWindowsStoreMode();
  if(!storeMode)throw Error('Original native Windows Store process required');
  if(!process.env.SystemRoot||! /^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot))throw new Error('Native Windows system directory required');
  const packageRoot=path.dirname(path.dirname(process.execPath));
  const source=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if(($r.PSObject.Properties.Name|Sort-Object)-join ',' -cne 'packageFullName,packageRoot,pid,storeMode'){throw 'Closed native package witness required'}
${nativeCustomerStoreIdentityScript}
[Console]::Write('package')
`;
  const result=execFileSync(path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',source],{encoding:'utf8',input:JSON.stringify({storeMode,pid:process.pid,packageFullName:path.basename(packageRoot),packageRoot}),timeout:15000,maxBuffer:1024,windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','ignore']}).trim();
  if(result!=='package')throw Error('Original native package resources required');
  nativeWindowsPackageRoot=packageRoot;
}
/** Establish the native package witness before the first private-profile query. */
export function prepareWindowsCustomerProfileVerifier():void {
  if(process.platform!=='win32')return;
  if(customerWindowsStoreMode()){
    attestNativeCustomerWindowsPackageRoot();
    if(!isNativeCustomerWindowsPackageResources(process.resourcesPath))throw Error('Original native package verifier resources required');
  }
  prepareWindowsProfileAclBinding(process.resourcesPath);
}
export function prepareWindowsCustomerHostProfile(profile:string,qualificationScopeId?:string,storeMode?:'store'|'local-test'):void {
  if(storeMode!==undefined&&(!['store','local-test'].includes(storeMode)||customerWindowsStoreMode()!==storeMode||qualificationScopeId))throw Error('Original Store profile required');
  if(qualificationScopeId!==undefined&&!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(qualificationScopeId))throw Error('Original qualification scope required');
  if(process.platform!=='win32')throw new Error('Native Windows customer profile required');
  if(!process.env.SystemRoot||! /^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot))throw new Error('Native Windows system directory required');
  const source=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$store=$null -ne $r.storeMode
$keys=if($store){'packageFullName,packageRoot,path,pid,storeMode'}elseif($null -ne $r.scopeId){'path,scopeId'}else{'path'}
if(($r.PSObject.Properties.Name|Sort-Object)-join ',' -cne $keys -or $r.path -isnot [string]){throw 'Closed native profile request required'}
if($store){
${nativeCustomerStoreIdentityScript}
}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$parent=[Environment]::GetFolderPath('ApplicationData')
$nativeHome=[Environment]::GetFolderPath('UserProfile')
if(!$parent -or !$nativeHome -or $parent -notmatch '^[A-Za-z]:\\' -or $nativeHome -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($parent) -ine (Join-Path $nativeHome 'AppData\Roaming')){throw 'Canonical native Windows roaming profile required'}
$profileName='Aglit Customer Host'
if($store){
 $parent=Join-Path $nativeHome '.aglit-ai'
 $profileName=if($r.storeMode -ceq 'local-test'){'customer-host-store-development'}else{'customer-host-store'}
}
if($null -ne $r.scopeId){if($r.scopeId -cnotmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'){throw 'Fixed native qualification profile required'};$profileName+=' Qualification '+$r.scopeId}
$expected=Join-Path $parent $profileName
if([IO.Path]::GetFullPath($r.path) -ine $expected){throw 'Exact native customer profile required'}
$existingParent=if(Test-Path -LiteralPath $parent){$parent}elseif($store){$nativeHome}else{throw 'Native roaming parent required'}
$ancestor=$existingParent
while($ancestor){$item=Get-Item -LiteralPath $ancestor -Force;if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical native profile parents required'};$next=[IO.Path]::GetDirectoryName($ancestor);if($next -eq $ancestor){break};$ancestor=$next}
$parentAcl=Get-Acl -LiteralPath $existingParent
$parentOwners=@($sid.Value);if($store){$parentOwners+=@('S-1-5-18','S-1-5-32-544')}
if($parentAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $parentOwners){throw 'Native user data parent owner required'}
foreach($rule in $parentAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
 if($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Write) -and $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18','S-1-5-32-544','S-1-3-0')){throw 'Private native roaming parent required'}
}
if(!(Test-Path -LiteralPath $expected)){
 $acl=New-Object Security.AccessControl.DirectorySecurity
 $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}
 Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class AglitCustomerPrivateDirectory {
 [StructLayout(LayoutKind.Sequential)] private struct Attributes { public int Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern bool CreateDirectory(string path, ref Attributes attributes);
 public static void CreateNew(string path, byte[] descriptor) {
  var pin=GCHandle.Alloc(descriptor,GCHandleType.Pinned);
  try { var attributes=new Attributes { Length=Marshal.SizeOf(typeof(Attributes)),Descriptor=pin.AddrOfPinnedObject(),Inherit=false };
   if(!CreateDirectory(path,ref attributes))throw new Win32Exception(Marshal.GetLastWin32Error());
  } finally { pin.Free(); }
 }
}
'@
 if($store -and !(Test-Path -LiteralPath $parent)){[AglitCustomerPrivateDirectory]::CreateNew($parent,$acl.GetSecurityDescriptorBinaryForm())}
 [AglitCustomerPrivateDirectory]::CreateNew($expected,$acl.GetSecurityDescriptorBinaryForm())
}
$item=Get-Item -LiteralPath $expected -Force;$actual=Get-Acl -LiteralPath $expected
if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$actual.AreAccessRulesProtected){throw 'Existing customer profile preserved'}
foreach($rule in $actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing customer profile preserved'}}
[Console]::Write('private')
`;
  const result=execFileSync(path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',source],{encoding:'utf8',input:JSON.stringify({path:profile,...(storeMode?{storeMode,pid:process.pid,packageFullName:path.basename(path.dirname(path.dirname(process.execPath))),packageRoot:path.dirname(path.dirname(process.execPath))}:{}),...(qualificationScopeId?{scopeId:qualificationScopeId}:{})}),timeout:15000,maxBuffer:1024,windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','ignore']}).trim();
  if(result!=='private'||!isPrivateCustomerProfile(profile))throw new Error('Private native Windows customer profile required');
  if(storeMode)nativeWindowsPackageRoot=path.dirname(path.dirname(process.execPath));
}
export function isPrivateCustomerProfile(profile: string): boolean {
  try {
    const stat = fs.lstatSync(profile);
    if (process.platform === 'win32') {
      if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(profile).toLowerCase() !== path.resolve(profile).toLowerCase()) return false;
      return windowsProfileAcl(profile,false);
    }
    return (
      stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      (stat.mode & 0o077) === 0 &&
      (!process.getuid || stat.uid === process.getuid()) &&
      fs.realpathSync(profile) === path.resolve(profile)
    );
  } catch {
    return false;
  }
}
export function isCustomerHostPackage(runtime: {
  packaged: boolean;
  platform: string;
  resourcesPath?: string;
}): boolean {
  if (!runtime.packaged || !['darwin','win32'].includes(runtime.platform) || !runtime.resourcesPath) return false;
  try {
    if (runtime.platform === 'darwin') {
    const plist = fs.readFileSync(path.join(runtime.resourcesPath, '..', 'Info.plist'), 'utf8');
    // Preserve the isolated legacy customer bundle. New customer releases retain
    // the standard app identity, so the same signed app can run managed or personal.
    if (!customerMacStoreMode()&&/<key>CFBundleIdentifier<\/key>\s*<string>ai\.aglit\.customer-host<\/string>/.test(plist)) return true;
    if (!(customerMacStoreMode()?/<key>CFBundleIdentifier<\/key>\s*<string>ai\.aglit\.desktop\.store<\/string>/:/<key>CFBundleIdentifier<\/key>\s*<string>ai\.aglit\.desktop<\/string>/).test(plist) ||
        hasManagedCustomerEnvironment() || process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID) return false;
    } else {
      if (path.basename(process.execPath).toLowerCase() !== 'aglit ai.exe' ||
          fs.realpathSync(runtime.resourcesPath).toLowerCase() !== path.join(path.dirname(fs.realpathSync(process.execPath)),'resources').toLowerCase() ||
          hasManagedCustomerEnvironment() || process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID) return false;
    }
    const entryPath = path.join(runtime.resourcesPath, 'customer-host-entry.json');
    const stat = fs.lstatSync(entryPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) return false;
    const entry = JSON.parse(fs.readFileSync(entryPath, 'utf8'));
    // This packaged marker selects a private profile only (Windows may be unsigned). It grants no
    // owner, device, guest, inference or publishing authority.
    if(Object.hasOwn(entry??{},'buildFlavor')&&entry.buildFlavor!=='managed-existing-vm')return false;
    const store=customerMacStoreMode();
    if(store&&(entry?.kind!=='aglit-mac-store-controller-entry-v1'||Object.hasOwn(entry,'buildFlavor')))return false;
    const vendor = entry?.kind === 'aglit-customer-controller-entry-v2';
    if (vendor && (runtime.platform !== 'darwin' || entry.setupSource !== 'official-vendor-image' || Object.hasOwn(entry, 'buildFlavor'))) return false;
    const expected: Record<string, unknown> = store || entry?.kind === 'aglit-customer-controller-entry-v1' || vendor ? {
      ...(entry.buildFlavor==='managed-existing-vm'?{buildFlavor:'managed-existing-vm'}:{}),
      ...(vendor||store ? { setupSource: 'official-vendor-image' } : {}),
      kind: store?'aglit-mac-store-controller-entry-v1':vendor ? 'aglit-customer-controller-entry-v2' : 'aglit-customer-controller-entry-v1', runtimeMode: 'production', managedIdentity: false,
      anywhereAccessDefault: false, guestActivationDefault: false, modelExecution: 'guest',
      setupAuthentication: 'native-local-os-owner', hostTaskRuntime: false,
      hostUpdateProtocol: store?'app-store-v1':vendor ? 'warm-generation-v2' : 'warm-generation-v1',
    } : {
      kind: 'aglit-customer-host-entry', runtimeMode: 'production', managedIdentity: false,
      anywhereAccessDefault: false, guestActivationDefault: false, hostLeaseMounted: true,
      sessionRevocationMounted: true, protectedAccountsMounted: true,
    };
    return Boolean(entry && typeof entry === 'object' && !Array.isArray(entry) &&
      Object.keys(entry).length === Object.keys(expected).length + 2 &&
      Object.entries(expected).every(([key, value]) => entry[key] === value) &&
      typeof entry.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(entry.sourceCommit) &&
      typeof entry.version === 'string' && /^\d+\.\d+\.\d+$/.test(entry.version));
  } catch {
    return false;
  }
}
/** Package selection only, after the ordinary packaged/native profile checks. */
export function isCustomerControllerPackage(resourcesPath: string): boolean {
  if (!isCustomerHostPackage({ packaged: true, platform: process.platform, resourcesPath })) return false;
  try { return ['aglit-customer-controller-entry-v1', 'aglit-customer-controller-entry-v2',...(customerMacStoreMode()?['aglit-mac-store-controller-entry-v1']:[])].includes(JSON.parse(fs.readFileSync(path.join(resourcesPath, 'customer-host-entry.json'), 'utf8')).kind); }
  catch { return false; }
}
export function hasManagedCustomerEnvironment(): boolean {
  return (
    ['AGLIT_MANAGED_DEVICE', 'AGLIT_MANAGED_RUNTIME', 'AGLIT_LOCAL_GUEST'].some(
      key => Boolean(process.env[key]) && !['0', 'false'].includes(process.env[key]!.toLowerCase())
    ) ||
    [
      'AGLIT_MANAGED_DEVICE_ID',
      'AGLIT_DEPLOY_GENERATION_ID',
      'AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT',
    ].some(key => Boolean(process.env[key]))
  );
}
export function assertFreshCustomerProfileEnvironment() {
  if (
    hasManagedCustomerEnvironment() ||
    (!configuredProfile &&
      [
        'AGLIT_USER_DATA_PATH',
        'AGLIT_ELECTRON_USER_DATA_PATH',
        'AGLIT_API_SDK_IPC_CONFIG_PATH',
        'AGLIT_SDK_IPC_CONFIG_PATH',
        'AGLIT_SDK_IPC_DIR',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID',
      ].some(key => Boolean(process.env[key]))) ||
    (configuredProfile &&
      (process.env.AGLIT_USER_DATA_PATH !== configuredProfile ||
        process.env.AGLIT_ELECTRON_USER_DATA_PATH !== configuredProfile ||
        process.env.AGLIT_API_SDK_IPC_CONFIG_PATH !==
          path.join(configuredProfile, 'ipc', 'sdk-ipc.json') ||
        process.env.AGLIT_SDK_IPC_CONFIG_PATH !==
          path.join(configuredProfile, 'ipc', 'sdk-ipc.json') ||
        process.env.AGLIT_SDK_IPC_DIR !== path.join(configuredProfile, 'ipc'))) ||
    process.env.NODE_ENV === 'development' ||
    process.env.AGLIT_RUNTIME_MODE === 'development'
  ) {
    const error = new Error('Customer package cannot inherit another runtime profile or identity');
    Object.assign(error, { code: 'AGLIT_CUSTOMER_PROFILE_DENIED' });
    throw error;
  }
}
/** The fixed installed Canary bundle is a persistent launch selector only.
 * Actual guest ownership and installed artifact admission remain independent. */
function customerMacRootInstallFlavor(): 'canary' | undefined {
  const bundle=path.resolve(process.resourcesPath,'../..');
  if(path.basename(bundle)!=='Aglit AI Canary.app')return;
  const supported=[path.join('/Applications','Aglit AI Canary.app'),path.join(userInfo().homedir,'Applications','Aglit AI Canary.app')];
  const executable=path.join(bundle,'Contents/MacOS/Aglit AI'),resources=path.join(bundle,'Contents/Resources');
  if(!supported.includes(bundle)||process.execPath!==executable||process.resourcesPath!==resources||
    fs.realpathSync(executable)!==executable||fs.realpathSync(resources)!==resources)throw Error('Canonical installed Canary application required');
  for(const directory of [bundle,path.join(bundle,'Contents'),path.join(bundle,'Contents/MacOS'),resources]){
    const stat=fs.lstatSync(directory);
    if(!stat.isDirectory()||stat.isSymbolicLink()||![0,process.getuid!()].includes(stat.uid)||(stat.mode&0o022))throw Error('Original Canary installation custody required');
  }
  const file=fs.lstatSync(executable);
  if(!file.isFile()||file.isSymbolicLink()||file.nlink!==1||![0,process.getuid!()].includes(file.uid)||(file.mode&0o022))throw Error('Original Canary executable required');
  return 'canary';
}
export function configureCustomerHostProfile(app: {
  isPackaged: boolean;
  getPath(name: string): string;
  setName(name: string): void;
  setPath(name: string, value: string): void;
}): boolean {
  if (
    !isCustomerHostPackage({
      packaged: app.isPackaged,
      platform: process.platform,
      resourcesPath: process.resourcesPath,
    })
  )
    return false;
  try {
    assertFreshCustomerProfileEnvironment();
    const miniComputer=process.platform==='win32'?customerMiniComputerArgument(process.argv):undefined;
    if(customerMacStoreMode()&&Object.hasOwn(process.env,'AGLIT_PUBLIC_RELEASE_URL'))throw Error('App Store updates are managed by macOS');
    const namespace = configuredNamespace ?? selectCustomerHostNamespace(process.platform === 'darwin'&&!customerMacStoreMode() ? process.env.AGLIT_PUBLIC_RELEASE_URL : undefined,
      process.platform === 'darwin'&&!customerMacStoreMode() ? customerMacRootInstallFlavor() : undefined);
    // Electron captures this name for its macOS encryption service before ready.
    // Preserve that identity across visible branding changes and app updates.
    app.setName('Aglit Mini Computer');
    // Freeze the root namespace before admitting any native child selector.
    let qualificationScopeId:string|undefined;
    const storeMode=customerWindowsStoreMode();
    // AppData is virtualized in AppX. Keep VM enrollment in a private, persistent
    // user directory, shared by updates and distinct from the existing EXE profile.
    const root=storeMode?path.join(userInfo().homedir,'.aglit-ai',storeMode==='local-test'?'customer-host-store-development':'customer-host-store'):path.join(app.getPath('appData'),namespace.profileName);
    let profile=root;
    const developmentSelectors=process.argv.filter(value=>value.startsWith('--aglit-mac-development-profile'));
    if(developmentSelectors.length){
      const match=developmentSelectors.length===1&&/^--aglit-mac-development-profile=([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.exec(developmentSelectors[0]);
      if(!customerMacStoreMode()||!match)throw Error('Signed Mac development profile required');
      // Only an actual Apple Development signature may select this fixed
      // container-local namespace. Store distributions cannot use the selector.
      execFileSync('/usr/bin/codesign',['--verify','--strict','-R','=anchor apple generic and identifier "ai.aglit.desktop.store" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists and certificate leaf[subject.OU] = "JXF6MR68Q8"',process.execPath],
        {stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:8192,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
      const developmentRoot=path.join(root,'Development Profiles');
      fs.mkdirSync(root,{recursive:true,mode:0o700});
      if(!isPrivateCustomerProfile(root))throw Error('Private Mac development parent required');
      try{fs.mkdirSync(developmentRoot,{mode:0o700})}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
      if(!isPrivateCustomerProfile(developmentRoot))throw Error('Private Mac development parent required');
      profile=path.join(developmentRoot,match[1]);
    }
    if(process.platform==='win32'&&(process.argv.includes('--aglit-public-qualification')||process.env.AGLIT_CUSTOMER_PUBLIC_QUALIFICATION==='1')){
      const {readMaintenance}=require('../../host-setup-shared/src/native/customer-download-maintenance.cjs');
      const {hashFile}=require('../../host-setup-shared/src/native/customer-download-process.cjs');
      const scope=readMaintenance().receipt;
      if(scope.originalState==='existing-customer'){
        const expected=path.join(app.getPath('appData'),CUSTOMER_HOST_PROFILE_NAME+' Qualification '+scope.scopeId);
        if(scope.phase!=='active'||scope.profilePath!==expected||path.resolve(process.execPath)!==path.join(scope.appPath,'Aglit AI.exe')||
          hashFile(process.execPath)!==scope.candidate.executableSha256||hashFile(path.join(process.resourcesPath,'app.asar'))!==scope.candidate.asarSha256||
          hashFile(path.join(process.resourcesPath,'customer-host-entry.json'))!==scope.candidate.entrySha256)throw Error('Actual root-admitted public qualification required');
        profile=expected;qualificationScopeId=scope.scopeId;
      }
    }
    if(miniComputer){
      if(qualificationScopeId)throw Error('Original qualification cannot select another computer');
      profile=customerMiniComputers(root,()=>{if(!isPrivateCustomerProfile(root))throw Error('Original native Host owner required');}).read(miniComputer).profile;
    }
    try { fs.lstatSync(profile); profileWasAbsent=false; }
    catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error; profileWasAbsent=true; }
    if(process.platform==='win32'){if(!miniComputer)prepareWindowsCustomerHostProfile(profile,qualificationScopeId,storeMode);else {if(!isPrivateCustomerProfile(profile))throw Error('Original private mini computer profile required');if(storeMode)attestNativeCustomerWindowsPackageRoot();}}
    else fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    if (!isPrivateCustomerProfile(profile)) {
      const error = new Error('Customer profile must be a private canonical directory');
      Object.assign(error, { code: 'AGLIT_CUSTOMER_PROFILE_DENIED' });
      throw error;
    }
    app.setPath('userData', profile);
    process.env.AGLIT_USER_DATA_PATH = profile;
    process.env.AGLIT_ELECTRON_USER_DATA_PATH = profile;
    process.env.AGLIT_SDK_IPC_DIR = path.join(profile, 'ipc');
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(profile, 'ipc', 'sdk-ipc.json');
    process.env.AGLIT_API_SDK_IPC_CONFIG_PATH = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
    process.env.AGLIT_CUSTOMER_VM_ONLY_HOST = '1';
    configuredProfile = profile;
    configuredNamespace = namespace;
    return true;
  } catch (cause) {
    const error = new Error('Customer profile initialization denied');
    Object.assign(error, { code: 'AGLIT_CUSTOMER_PROFILE_DENIED', cause });
    throw error;
  }
}

/** Windows has ACLs rather than POSIX mode bits. Never repair an existing profile. */

/** Immutable signed package selection only; actual native enrollment is mandatory. */
export function isManagedExistingVmPackage(resourcesPath:string):boolean {
 if(!isCustomerControllerPackage(resourcesPath))return false;
 return JSON.parse(fs.readFileSync(path.join(resourcesPath,'customer-host-entry.json'),'utf8')).buildFlavor==='managed-existing-vm';
}
