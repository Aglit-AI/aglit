import {windowsProfileAcl} from './customer-windows-profile-acl';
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
/** Native package selection only; a development package never adopts the installed Host profile. */
export function isCustomerWindowsStoreDevelopment(): boolean {
  if(process.platform!=='win32'||process.windowsStore!==true)return false;
  const packageName=path.basename(path.dirname(path.dirname(process.execPath)));
  const prefix=storeIdentity.identityName+'.Development_';
  return packageName.startsWith(prefix)&&/^\d+\.\d+\.\d+\.\d+_x64__[a-z0-9]{13}$/.test(packageName.slice(prefix.length));
}

let configuredProfile: string | undefined;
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
export function prepareWindowsCustomerHostProfile(profile:string,qualificationScopeId?:string,storeDevelopment=false):void {
  if(storeDevelopment&&(!isCustomerWindowsStoreDevelopment()||qualificationScopeId))throw Error('Original Store development profile required');
  if(qualificationScopeId!==undefined&&!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(qualificationScopeId))throw Error('Original qualification scope required');
  if(process.platform!=='win32')throw new Error('Native Windows customer profile required');
  if(!process.env.SystemRoot||! /^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot))throw new Error('Native Windows system directory required');
  const source=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$parent=[Environment]::GetFolderPath('ApplicationData')
$nativeHome=[Environment]::GetFolderPath('UserProfile')
if(!$parent -or !$nativeHome -or $parent -notmatch '^[A-Za-z]:\\' -or $nativeHome -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($parent) -ine (Join-Path $nativeHome 'AppData\Roaming')){throw 'Canonical native Windows roaming profile required'}
$profileName='Aglit Customer Host'
if($r.storeDevelopment -eq $true){$profileName+=' Store Development'}
if($null -ne $r.scopeId){if($r.scopeId -cnotmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'){throw 'Fixed native qualification profile required'};$profileName+=' Qualification '+$r.scopeId}
$expected=Join-Path $parent $profileName
if([IO.Path]::GetFullPath($r.path) -ine $expected){throw 'Exact native customer profile required'}
$ancestor=$parent
while($ancestor){$item=Get-Item -LiteralPath $ancestor -Force;if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical native profile parents required'};$next=[IO.Path]::GetDirectoryName($ancestor);if($next -eq $ancestor){break};$ancestor=$next}
$parentAcl=Get-Acl -LiteralPath $parent
if($parentAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){throw 'Native roaming profile owner required'}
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
 [AglitCustomerPrivateDirectory]::CreateNew($expected,$acl.GetSecurityDescriptorBinaryForm())
}
$item=Get-Item -LiteralPath $expected -Force;$actual=Get-Acl -LiteralPath $expected
if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$actual.AreAccessRulesProtected){throw 'Existing customer profile preserved'}
foreach($rule in $actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing customer profile preserved'}}
[Console]::Write('private')
`;
  const result=execFileSync(path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',source],{encoding:'utf8',input:JSON.stringify({path:profile,...(storeDevelopment?{storeDevelopment:true}:{}),...(qualificationScopeId?{scopeId:qualificationScopeId}:{})}),timeout:15000,maxBuffer:1024,windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','ignore']}).trim();
  if(result!=='private'||!isPrivateCustomerProfile(profile))throw new Error('Private native Windows customer profile required');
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
    if (/<key>CFBundleIdentifier<\/key>\s*<string>ai\.aglit\.customer-host<\/string>/.test(plist)) return true;
    if (!/<key>CFBundleIdentifier<\/key>\s*<string>ai\.aglit\.desktop<\/string>/.test(plist) ||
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
    const vendor = entry?.kind === 'aglit-customer-controller-entry-v2';
    if (vendor && (runtime.platform !== 'darwin' || entry.setupSource !== 'official-vendor-image' || Object.hasOwn(entry, 'buildFlavor'))) return false;
    const expected: Record<string, unknown> = entry?.kind === 'aglit-customer-controller-entry-v1' || vendor ? {
      ...(entry.buildFlavor==='managed-existing-vm'?{buildFlavor:'managed-existing-vm'}:{}),
      ...(vendor ? { setupSource: 'official-vendor-image' } : {}),
      kind: vendor ? 'aglit-customer-controller-entry-v2' : 'aglit-customer-controller-entry-v1', runtimeMode: 'production', managedIdentity: false,
      anywhereAccessDefault: false, guestActivationDefault: false, modelExecution: 'guest',
      setupAuthentication: 'native-local-os-owner', hostTaskRuntime: false,
      hostUpdateProtocol: vendor ? 'warm-generation-v2' : 'warm-generation-v1',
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
  try { return ['aglit-customer-controller-entry-v1', 'aglit-customer-controller-entry-v2'].includes(JSON.parse(fs.readFileSync(path.join(resourcesPath, 'customer-host-entry.json'), 'utf8')).kind); }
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
    const namespace = configuredNamespace ?? selectCustomerHostNamespace(process.platform === 'darwin' ? process.env.AGLIT_PUBLIC_RELEASE_URL : undefined,
      process.platform === 'darwin' ? customerMacRootInstallFlavor() : undefined);
    app.setName(namespace.profileName);
    // Freeze the root namespace before admitting any native child selector.
    let qualificationScopeId:string|undefined;
    const storeDevelopment=isCustomerWindowsStoreDevelopment();
    const root=path.join(app.getPath('appData'),storeDevelopment?CUSTOMER_HOST_PROFILE_NAME+' Store Development':namespace.profileName);
    let profile=root;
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
    if(process.platform==='win32'){if(!miniComputer)prepareWindowsCustomerHostProfile(profile,qualificationScopeId,storeDevelopment);else if(!isPrivateCustomerProfile(profile))throw Error('Original private mini computer profile required');}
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
